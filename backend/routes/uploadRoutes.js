const express = require('express');
const multer = require('multer');
const router = express.Router();
const uploadService = require('../services/uploadService');

// Configure multer for memory storage (we'll stream chunks directly)
const storage = multer.memoryStorage();
const upload = multer({ 
    storage,
    limits: { 
        fileSize: uploadService.CHUNK_SIZE + 1024 // Allow slightly larger than chunk size
    }
});

/**
 * POST /api/upload/initialize
 * Handshake: Initialize upload session
 * Body: { filename, totalSize, totalChunks, optionalHash? }
 * Returns: { uploadId, uploadedChunks: [] }
 */
router.post('/initialize', async (req, res) => {
    try {
        const { filename, totalSize, totalChunks, optionalHash } = req.body;
        
        if (!filename || !totalSize || !totalChunks) {
            return res.status(400).json({ 
                error: 'Missing required fields: filename, totalSize, totalChunks' 
            });
        }
        
        const result = await uploadService.initializeUpload(
            filename, 
            totalSize, 
            totalChunks, 
            optionalHash
        );
        
        res.json(result);
    } catch (error) {
        console.error('Initialize upload error:', error);
        res.status(500).json({ error: error.message });
    }
});

/**
 * GET /api/upload/resume/:uploadId
 * Resume upload: Get already uploaded chunks
 * Returns: { uploadId, filename, totalSize, totalChunks, status, uploadedChunks }
 */
router.get('/resume/:uploadId', async (req, res) => {
    try {
        const { uploadId } = req.params;
        const result = await uploadService.resumeUpload(uploadId);
        res.json(result);
    } catch (error) {
        console.error('Resume upload error:', error);
        res.status(404).json({ error: error.message });
    }
});

/**
 * POST /api/upload/chunk/:uploadId/:chunkIndex
 * Upload a single chunk
 * Body: chunk file (multipart/form-data)
 * Returns: { success, alreadyReceived? }
 */
router.post('/chunk/:uploadId/:chunkIndex', upload.single('chunk'), async (req, res) => {
    try {
        const { uploadId, chunkIndex } = req.params;
        const chunkIndexNum = parseInt(chunkIndex, 10);
        
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ error: 'No chunk data provided' });
        }
        
        // Simulate 30% network failure for testing (remove in production)
        if (process.env.SIMULATE_FAILURE === 'true' && Math.random() < 0.3) {
            return res.status(500).json({ error: 'Simulated network failure' });
        }
        
        const result = await uploadService.uploadChunk(
            uploadId, 
            chunkIndexNum, 
            req.file.buffer
        );
        
        res.json(result);
    } catch (error) {
        console.error('Upload chunk error:', error);
        res.status(500).json({ error: error.message });
    }
});

/**
 * POST /api/upload/finalize/:uploadId
 * Finalize upload: Verify all chunks, compute hash, inspect ZIP
 * Returns: { success, hash, zipContents, finalPath }
 */
router.post('/finalize/:uploadId', async (req, res) => {
    try {
        const { uploadId } = req.params;
        const result = await uploadService.finalizeUpload(uploadId);
        res.json(result);
    } catch (error) {
        console.error('Finalize upload error:', error);
        res.status(500).json({ error: error.message });
    }
});

/**
 * GET /api/upload/status/:uploadId
 * Get upload status and progress
 * Returns: { uploadId, filename, totalSize, totalChunks, receivedChunks, status, progress }
 */
router.get('/status/:uploadId', async (req, res) => {
    try {
        const { uploadId } = req.params;
        const result = await uploadService.getUploadStatus(uploadId);
        res.json(result);
    } catch (error) {
        console.error('Get status error:', error);
        res.status(404).json({ error: error.message });
    }
});

/**
 * DELETE /api/upload/:uploadId
 * Delete upload: Remove file and database records
 * Returns: { success }
 */
router.delete('/:uploadId', async (req, res) => {
    try {
        const { uploadId } = req.params;
        const result = await uploadService.deleteUpload(uploadId);
        res.json(result);
    } catch (error) {
        console.error('Delete upload error:', error);
        res.status(404).json({ error: error.message });
    }
});

module.exports = router;
