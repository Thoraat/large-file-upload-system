import axios from 'axios';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:3001';

const api = axios.create({
    baseURL: `${API_URL}/api/upload`,
    timeout: 300000, // 5 minutes timeout for large uploads
});

/**
 * Initialize upload session (handshake)
 */
export async function initializeUpload(filename, totalSize, totalChunks, optionalHash) {
    const response = await api.post('/initialize', {
        filename,
        totalSize,
        totalChunks,
        optionalHash
    });
    return response.data;
}

/**
 * Resume upload - get already uploaded chunks
 */
export async function resumeUpload(uploadId) {
    const response = await api.get(`/resume/${uploadId}`);
    return response.data;
}

/**
 * Upload a single chunk
 */
export async function uploadChunk(uploadId, chunkIndex, chunkBlob) {
    const formData = new FormData();
    formData.append('chunk', chunkBlob);
    
    const response = await api.post(`/chunk/${uploadId}/${chunkIndex}`, formData, {
        headers: {
            'Content-Type': 'multipart/form-data',
        },
    });
    return response.data;
}

/**
 * Finalize upload
 */
export async function finalizeUpload(uploadId) {
    const response = await api.post(`/finalize/${uploadId}`);
    return response.data;
}

/**
 * Get upload status
 */
export async function getUploadStatus(uploadId) {
    const response = await api.get(`/status/${uploadId}`);
    return response.data;
}

/**
 * Delete upload
 */
export async function deleteUpload(uploadId) {
    const response = await api.delete(`/${uploadId}`);
    return response.data;
}
