const fs = require('fs-extra');
const crypto = require('crypto');
const path = require('path');
const yauzl = require('yauzl');

/**
 * Compute SHA-256 hash of a file using streaming (memory-efficient)
 * @param {string} filePath - Path to the file
 * @returns {Promise<string>} - Hex digest of SHA-256 hash
 */
async function computeFileHash(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        
        stream.on('data', (chunk) => {
            hash.update(chunk);
        });
        
        stream.on('end', () => {
            resolve(hash.digest('hex'));
        });
        
        stream.on('error', (err) => {
            reject(err);
        });
    });
}

/**
 * Streamingly inspect ZIP file and list top-level filenames
 * Uses yauzl which reads ZIP files without extracting
 * @param {string} zipPath - Path to the ZIP file
 * @returns {Promise<string[]>} - Array of top-level filenames
 */
async function inspectZipFile(zipPath) {
    return new Promise((resolve, reject) => {
        const filenames = [];
        
        yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
            if (err) {
                return reject(err);
            }
            
            zipfile.readEntry();
            
            zipfile.on('entry', (entry) => {
                // Only include top-level files (no nested directories)
                // Check if entry is a file (not a directory) and is at root level
                if (!entry.fileName.endsWith('/') && !entry.fileName.includes('/')) {
                    filenames.push(entry.fileName);
                }
                
                zipfile.readEntry();
            });
            
            zipfile.on('end', () => {
                resolve(filenames);
            });
            
            zipfile.on('error', (err) => {
                reject(err);
            });
        });
    });
}

/**
 * Ensure upload directory exists
 * @param {string} uploadDir - Path to upload directory
 */
async function ensureUploadDir(uploadDir) {
    await fs.ensureDir(uploadDir);
}

/**
 * Get file path for an upload
 * @param {string} uploadDir - Base upload directory
 * @param {string} uploadId - Upload ID
 * @returns {string} - Full file path
 */
function getUploadFilePath(uploadDir, uploadId) {
    return path.join(uploadDir, `${uploadId}.tmp`);
}

/**
 * Get final file path (after completion)
 * @param {string} uploadDir - Base upload directory
 * @param {string} uploadId - Upload ID
 * @param {string} filename - Original filename
 * @returns {string} - Final file path
 */
function getFinalFilePath(uploadDir, uploadId, filename) {
    return path.join(uploadDir, `${uploadId}_${filename}`);
}

module.exports = {
    computeFileHash,
    inspectZipFile,
    ensureUploadDir,
    getUploadFilePath,
    getFinalFilePath
};
