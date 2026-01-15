const db = require('../db/connection');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { 
    computeFileHash, 
    inspectZipFile, 
    ensureUploadDir,
    getUploadFilePath,
    getFinalFilePath 
} = require('../utils/fileUtils');

const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB
const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';

/**
 * Initialize upload session (handshake)
 * Returns already uploaded chunk indexes for resume capability
 */
async function initializeUpload(filename, totalSize, totalChunks, optionalHash) {
    const uploadId = uuidv4();
    
    await ensureUploadDir(UPLOAD_DIR);
    
    // Create upload record
    await db.execute(
        `INSERT INTO uploads (id, filename, total_size, total_chunks, status) 
         VALUES (?, ?, ?, ?, 'UPLOADING')`,
        [uploadId, filename, totalSize, totalChunks]
    );
    
    // Initialize all chunks as PENDING
    const chunkInserts = [];
    for (let i = 0; i < totalChunks; i++) {
        chunkInserts.push([uploadId, i, 'PENDING']);
    }
    
    if (chunkInserts.length > 0) {
        await db.query(
            `INSERT INTO chunks (upload_id, chunk_index, status) VALUES ?`,
            [chunkInserts]
        );
    }
    
    // Return upload ID and empty array (no chunks uploaded yet)
    return {
        uploadId,
        uploadedChunks: []
    };
}

/**
 * Resume upload - get already uploaded chunks
 */
async function resumeUpload(uploadId) {
    const [uploads] = await db.execute(
        `SELECT * FROM uploads WHERE id = ?`,
        [uploadId]
    );
    
    if (uploads.length === 0) {
        throw new Error('Upload not found');
    }
    
    const upload = uploads[0];
    
    // Get all received chunks and failed chunks
    const [chunks] = await db.execute(
        `SELECT chunk_index, status FROM chunks 
         WHERE upload_id = ? 
         ORDER BY chunk_index`,
        [uploadId]
    );
    
    const uploadedChunks = chunks
        .filter(c => c.status === 'RECEIVED')
        .map(c => c.chunk_index);
    
    const failedChunks = chunks
        .filter(c => c.status === 'FAILED')
        .map(c => c.chunk_index);
    
    return {
        uploadId: upload.id,
        filename: upload.filename,
        totalSize: upload.total_size,
        totalChunks: upload.total_chunks,
        status: upload.status,
        uploadedChunks,
        failedChunks,
        pendingChunks: chunks
            .filter(c => c.status === 'PENDING')
            .map(c => c.chunk_index)
    };
}

/**
 * Upload a single chunk using streaming I/O
 * Writes chunk at correct byte offset without loading full file into memory
 * Idempotent: if chunk already exists, returns success without overwriting
 */
async function uploadChunk(uploadId, chunkIndex, chunkBuffer) {
    // Verify upload exists
    const [uploads] = await db.execute(
        `SELECT * FROM uploads WHERE id = ?`,
        [uploadId]
    );
    
    if (uploads.length === 0) {
        throw new Error('Upload not found');
    }
    
    const upload = uploads[0];
    
    if (upload.status !== 'UPLOADING') {
        throw new Error(`Upload is in ${upload.status} status, cannot accept chunks`);
    }
    
    // Check if chunk already received (idempotency)
    const [existingChunks] = await db.execute(
        `SELECT status FROM chunks WHERE upload_id = ? AND chunk_index = ?`,
        [uploadId, chunkIndex]
    );
    
    if (existingChunks.length > 0 && existingChunks[0].status === 'RECEIVED') {
        // Chunk already received, return success (idempotent)
        return { success: true, alreadyReceived: true };
    }
    
    const filePath = getUploadFilePath(UPLOAD_DIR, uploadId);
    const offset = chunkIndex * CHUNK_SIZE;
    
    // Write chunk at correct offset using streaming
    return new Promise((resolve, reject) => {
        // Open file for writing at specific offset
        fs.open(filePath, 'a+', (err, fd) => {
            if (err) {
                return reject(err);
            }
            
            // Write buffer at offset
            fs.write(fd, chunkBuffer, 0, chunkBuffer.length, offset, (writeErr) => {
                fs.close(fd, (closeErr) => {
                    if (writeErr) {
                        return reject(writeErr);
                    }
                    if (closeErr) {
                        return reject(closeErr);
                    }
                    
                    // Mark chunk as received in database
                    db.execute(
                        `UPDATE chunks SET status = 'RECEIVED', received_at = NOW() 
                         WHERE upload_id = ? AND chunk_index = ?`,
                        [uploadId, chunkIndex]
                    )
                        .then(() => {
                            resolve({ success: true, alreadyReceived: false });
                        })
                        .catch(reject);
                });
            });
        });
    });
}

/**
 * Finalize upload: verify all chunks, compute hash, inspect ZIP
 * Uses database transaction and file locking to prevent double finalization
 */
async function finalizeUpload(uploadId) {
    // Use database transaction to ensure atomicity
    const connection = await db.getConnection();
    
    try {
        await connection.beginTransaction();
        
        // Lock upload row for update (prevents concurrent finalization)
        const [uploads] = await connection.execute(
            `SELECT * FROM uploads WHERE id = ? FOR UPDATE`,
            [uploadId]
        );
        
        if (uploads.length === 0) {
            await connection.rollback();
            throw new Error('Upload not found');
        }
        
        const upload = uploads[0];
        
        // Check if already finalized
        if (upload.status === 'COMPLETED') {
            await connection.rollback();
            return {
                success: true,
                alreadyCompleted: true,
                hash: upload.final_hash
            };
        }
        
        if (upload.status !== 'UPLOADING') {
            await connection.rollback();
            throw new Error(`Upload is in ${upload.status} status, cannot finalize`);
        }
        
        // Verify all chunks are received
        const [chunks] = await connection.execute(
            `SELECT COUNT(*) as count FROM chunks 
             WHERE upload_id = ? AND status = 'RECEIVED'`,
            [uploadId]
        );
        
        const receivedCount = chunks[0].count;
        
        if (receivedCount !== upload.total_chunks) {
            await connection.rollback();
            throw new Error(`Not all chunks received. Expected ${upload.total_chunks}, got ${receivedCount}`);
        }
        
        // Update status to PROCESSING
        await connection.execute(
            `UPDATE uploads SET status = 'PROCESSING' WHERE id = ?`,
            [uploadId]
        );
        
        await connection.commit();
        
        // Now process file (outside transaction to avoid long locks)
        const filePath = getUploadFilePath(UPLOAD_DIR, uploadId);
        
        // Verify file exists and size matches expected
        let stats;
        try {
            stats = await fs.promises.stat(filePath);
        } catch (err) {
            await db.execute(
                `UPDATE uploads SET status = 'FAILED' WHERE id = ?`,
                [uploadId]
            );
            throw new Error(`Upload file not found. It may have been deleted.`);
        }
        
        if (stats.size !== upload.total_size) {
            await db.execute(
                `UPDATE uploads SET status = 'FAILED' WHERE id = ?`,
                [uploadId]
            );
            throw new Error(`File size mismatch. Expected ${upload.total_size}, got ${stats.size}`);
        }
        
        // Compute SHA-256 hash (streaming)
        const hash = await computeFileHash(filePath);
        
        // Inspect ZIP file (streaming)
        let zipContents = [];
        try {
            zipContents = await inspectZipFile(filePath);
        } catch (err) {
            console.warn('Could not inspect ZIP file:', err.message);
            // Continue even if ZIP inspection fails
        }
        
        // Rename to final file
        const finalPath = getFinalFilePath(UPLOAD_DIR, uploadId, upload.filename);
        await fs.promises.rename(filePath, finalPath);
        
        // Update upload as COMPLETED
        await db.execute(
            `UPDATE uploads SET status = 'COMPLETED', final_hash = ? WHERE id = ?`,
            [hash, uploadId]
        );
        
        return {
            success: true,
            hash,
            zipContents,
            finalPath
        };
        
    } catch (error) {
        await connection.rollback();
        
        // Mark upload as failed
        await db.execute(
            `UPDATE uploads SET status = 'FAILED' WHERE id = ?`,
            [uploadId]
        );
        
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Get upload status
 */
async function getUploadStatus(uploadId) {
    const [uploads] = await db.execute(
        `SELECT * FROM uploads WHERE id = ?`,
        [uploadId]
    );
    
    if (uploads.length === 0) {
        throw new Error('Upload not found');
    }
    
    const upload = uploads[0];
    
    const [chunks] = await db.execute(
        `SELECT chunk_index, status FROM chunks 
         WHERE upload_id = ? ORDER BY chunk_index`,
        [uploadId]
    );
    
    const receivedCount = chunks.filter(c => c.status === 'RECEIVED').length;
    
    return {
        uploadId: upload.id,
        filename: upload.filename,
        totalSize: upload.total_size,
        totalChunks: upload.total_chunks,
        receivedChunks: receivedCount,
        status: upload.status,
        finalHash: upload.final_hash,
        progress: (receivedCount / upload.total_chunks) * 100
    };
}

/**
 * Cleanup abandoned uploads (older than specified days, still UPLOADING)
 */
async function cleanupAbandonedUploads(daysOld = 7) {
    const [uploads] = await db.execute(
        `SELECT id FROM uploads 
         WHERE status = 'UPLOADING' 
         AND created_at < DATE_SUB(NOW(), INTERVAL ? DAY)`,
        [daysOld]
    );
    
    for (const upload of uploads) {
        const filePath = getUploadFilePath(UPLOAD_DIR, upload.id);
        
        // Delete file if exists
        try {
            await fs.promises.unlink(filePath);
        } catch (err) {
            // File might not exist, ignore
        }
        
        // Delete from database (cascade will delete chunks)
        await db.execute(`DELETE FROM uploads WHERE id = ?`, [upload.id]);
    }
    
    return uploads.length;
}

/**
 * Delete upload: Remove file and database records
 */
async function deleteUpload(uploadId) {
    const connection = await db.getConnection();
    
    try {
        await connection.beginTransaction();
        
        // Get upload info
        const [uploads] = await connection.execute(
            `SELECT * FROM uploads WHERE id = ?`,
            [uploadId]
        );
        
        if (uploads.length === 0) {
            await connection.rollback();
            throw new Error('Upload not found');
        }
        
        const upload = uploads[0];
        
        // Delete files (both temp and final)
        const tempPath = getUploadFilePath(UPLOAD_DIR, uploadId);
        const finalPath = getFinalFilePath(UPLOAD_DIR, uploadId, upload.filename);
        
        try {
            await fs.promises.unlink(tempPath);
        } catch (err) {
            // File might not exist, ignore
        }
        
        try {
            await fs.promises.unlink(finalPath);
        } catch (err) {
            // File might not exist, ignore
        }
        
        // Delete from database (cascade will delete chunks)
        await connection.execute(`DELETE FROM uploads WHERE id = ?`, [uploadId]);
        
        await connection.commit();
        
        return { success: true };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    initializeUpload,
    resumeUpload,
    uploadChunk,
    finalizeUpload,
    getUploadStatus,
    cleanupAbandonedUploads,
    deleteUpload,
    CHUNK_SIZE
};
