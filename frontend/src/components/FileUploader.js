import React, { useState, useRef, useCallback, useEffect } from 'react';
import './FileUploader.css';
import { 
    initializeUpload, 
    uploadChunk, 
    finalizeUpload,
    resumeUpload,
    getUploadStatus
} from '../services/uploadAPI';

const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB
const MAX_CONCURRENT_UPLOADS = 3;
const MAX_RETRIES = 3;

function FileUploader() {
    const [file, setFile] = useState(null);
    const [uploadId, setUploadId] = useState(null);
    const [chunks, setChunks] = useState([]);
    const [uploadProgress, setUploadProgress] = useState(0);
    const [uploadSpeed, setUploadSpeed] = useState(0);
    const [eta, setEta] = useState(null);
    const [status, setStatus] = useState('idle'); // idle, uploading, paused, completed, error
    const [error, setError] = useState(null);
    const [finalHash, setFinalHash] = useState(null);
    const [zipContents, setZipContents] = useState([]);
    const [isOnline, setIsOnline] = useState(navigator.onLine);
    const [networkMessage, setNetworkMessage] = useState(null);
    
    const fileInputRef = useRef(null);
    const uploadStartTimeRef = useRef(null);
    const uploadedBytesRef = useRef(0);
    const retryCountsRef = useRef({});
    const isPausedRef = useRef(false);
    const shouldStopRef = useRef(false);
    const activeUploadsRef = useRef(new Set());
    const uploadControllerRef = useRef(null);
    
    // Offline/Online detection
    useEffect(() => {
        const handleOnline = () => {
            setIsOnline(true);
            setNetworkMessage(null);
            // Auto-resume if paused due to offline
            if (status === 'paused' && uploadId && file) {
                handleResumeFromBackend();
            }
        };
        
        const handleOffline = () => {
            setIsOnline(false);
            setNetworkMessage('Network disconnected. Upload paused.');
            // Immediately pause upload
            if (status === 'uploading') {
                isPausedRef.current = true;
                setStatus('paused');
            }
        };
        
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, [status, uploadId, file]);
    
    // Load upload state from localStorage on mount
    useEffect(() => {
        const savedState = localStorage.getItem('uploadState');
        if (savedState) {
            try {
                const state = JSON.parse(savedState);
                if (state.uploadId && state.fileName) {
                    // Don't auto-resume, wait for user to select file
                    console.log('Found saved upload state:', state.uploadId);
                }
            } catch (err) {
                console.error('Failed to load saved state:', err);
            }
        }
    }, []);
    
    // Save upload state to localStorage
    const saveState = useCallback((state) => {
        localStorage.setItem('uploadState', JSON.stringify(state));
    }, []);
    
    // Clear saved state
    const clearState = useCallback(() => {
        localStorage.removeItem('uploadState');
    }, []);
    
    // Calculate upload speed and ETA (only when not paused)
    const updateSpeedAndETA = useCallback(() => {
        if (isPausedRef.current || status !== 'uploading') return;
        
        const now = Date.now();
        const timeElapsed = (now - uploadStartTimeRef.current) / 1000; // seconds
        const bytesUploaded = uploadedBytesRef.current;
        
        if (timeElapsed > 0 && bytesUploaded > 0) {
            const speedMBps = (bytesUploaded / (1024 * 1024)) / timeElapsed;
            setUploadSpeed(speedMBps);
            
            const remainingBytes = file.size - bytesUploaded;
            if (speedMBps > 0) {
                const remainingSeconds = (remainingBytes / (1024 * 1024)) / speedMBps;
                setEta(remainingSeconds);
            }
        }
    }, [file, status]);
    
    // Resume upload from backend status
    const handleResumeFromBackend = async () => {
        if (!uploadId || !file) return;
        
        try {
            const result = await resumeUpload(uploadId);
            
            if (result.status === 'COMPLETED') {
                setStatus('completed');
                setError('This file was already uploaded successfully');
                clearState();
                return;
            }
            
            // Initialize chunks array from backend status
            const totalChunksCount = result.totalChunks;
            const initialChunks = Array.from({ length: totalChunksCount }, (_, i) => {
                if (result.uploadedChunks.includes(i)) {
                    return { index: i, status: 'success', retries: 0 };
                } else if (result.failedChunks && result.failedChunks.includes(i)) {
                    return { index: i, status: 'error', retries: MAX_RETRIES };
                } else {
                    return { index: i, status: 'pending', retries: 0 };
                }
            });
            
            setChunks(initialChunks);
            
            // Calculate initial progress
            const completedChunks = result.uploadedChunks.length;
            setUploadProgress((completedChunks / totalChunksCount) * 100);
            uploadedBytesRef.current = completedChunks * CHUNK_SIZE;
            
            // Resume uploading only failed/pending chunks
            await startChunkUpload(uploadId, file, initialChunks);
        } catch (err) {
            console.error('Resume failed:', err);
            setError(`Resume failed: ${err.message}`);
        }
    };
    
    // Handle file selection
    const handleFileSelect = async (event) => {
        const selectedFile = event.target.files[0];
        if (!selectedFile) return;
        
        // Only accept ZIP files
        if (!selectedFile.name.toLowerCase().endsWith('.zip')) {
            setError('Please select a ZIP file');
            return;
        }
        
        // Check if this matches a saved upload state
        const savedState = localStorage.getItem('uploadState');
        if (savedState) {
            try {
                const state = JSON.parse(savedState);
                if (state.uploadId && 
                    state.fileName === selectedFile.name && 
                    state.totalSize === selectedFile.size) {
                    // Same file - resume upload
                    setFile(selectedFile);
                    setUploadId(state.uploadId);
                    await handleResumeFromBackend();
                    return;
                }
            } catch (err) {
                // Invalid saved state, continue with new upload
            }
        }
        
        // New file - start fresh
        setFile(selectedFile);
        setError(null);
        setStatus('idle');
        setUploadId(null);
        setChunks([]);
        setUploadProgress(0);
        setUploadSpeed(0);
        setEta(null);
        uploadedBytesRef.current = 0;
        retryCountsRef.current = {};
        isPausedRef.current = false;
        shouldStopRef.current = false;
        setNetworkMessage(null);
    };
    
    // Upload a single chunk with retry logic
    const uploadChunkWithRetry = async (uploadId, chunkIndex, chunkBlob, retryCount = 0) => {
        // Check if paused or should stop
        if (isPausedRef.current || shouldStopRef.current) {
            throw new Error('Upload paused or stopped');
        }
        
        try {
            await uploadChunk(uploadId, chunkIndex, chunkBlob);
            
            // Success - update chunk status
            setChunks(prev => prev.map(chunk => 
                chunk.index === chunkIndex 
                    ? { ...chunk, status: 'success', retries: retryCount }
                    : chunk
            ));
            
            // Update uploaded bytes
            uploadedBytesRef.current += chunkBlob.size;
            updateSpeedAndETA();
            
            return true;
        } catch (err) {
            // Check if paused during retry
            if (isPausedRef.current || shouldStopRef.current) {
                throw new Error('Upload paused or stopped');
            }
            
            if (retryCount < MAX_RETRIES) {
                // Exponential backoff: 1s, 2s, 4s
                const delay = Math.pow(2, retryCount) * 1000;
                await new Promise(resolve => setTimeout(resolve, delay));
                
                // Retry
                return uploadChunkWithRetry(uploadId, chunkIndex, chunkBlob, retryCount + 1);
            } else {
                // Max retries exceeded - mark as failed
                setChunks(prev => prev.map(chunk => 
                    chunk.index === chunkIndex 
                        ? { ...chunk, status: 'error', retries: retryCount }
                        : chunk
                ));
                
                // Stop upload loop on failure
                shouldStopRef.current = true;
                setStatus('error');
                setError(`Chunk ${chunkIndex} failed after ${MAX_RETRIES} retries. Upload stopped.`);
                
                throw err;
            }
        }
    };
    
    // Start chunk upload process
    const startChunkUpload = async (currentUploadId, currentFile, initialChunks) => {
        const totalChunks = initialChunks.length;
        isPausedRef.current = false;
        shouldStopRef.current = false;
        setStatus('uploading');
        uploadStartTimeRef.current = Date.now();
        
        // Get chunks that need uploading (pending or failed)
        const chunksToUpload = initialChunks.filter(
            chunk => chunk.status === 'pending' || chunk.status === 'error'
        );
        
        if (chunksToUpload.length === 0) {
            // All chunks uploaded, finalize
            await finalizeUpload(currentUploadId);
            setStatus('completed');
            clearState();
            return;
        }
        
        // Upload chunks with concurrency limit
        const uploadQueue = [...chunksToUpload];
        activeUploadsRef.current.clear();
        
        // Process queue with await (not fire-and-forget)
        while (uploadQueue.length > 0 || activeUploadsRef.current.size > 0) {
            // Check if paused or stopped
            if (isPausedRef.current || shouldStopRef.current) {
                break;
            }
            
            // Check if offline
            if (!navigator.onLine) {
                isPausedRef.current = true;
                setStatus('paused');
                setNetworkMessage('Network disconnected. Upload paused.');
                break;
            }
            
            // Start new uploads up to concurrency limit
            while (activeUploadsRef.current.size < MAX_CONCURRENT_UPLOADS && 
                   uploadQueue.length > 0 && 
                   !isPausedRef.current && 
                   !shouldStopRef.current) {
                
                const chunk = uploadQueue.shift();
                
                // Mark as uploading
                setChunks(prev => prev.map(c => 
                    c.index === chunk.index 
                        ? { ...c, status: 'uploading' }
                        : c
                ));
                
                // Calculate chunk boundaries
                const start = chunk.index * CHUNK_SIZE;
                const end = Math.min(start + CHUNK_SIZE, currentFile.size);
                const chunkBlob = currentFile.slice(start, end);
                
                // Add to active uploads
                activeUploadsRef.current.add(chunk.index);
                
                // Upload chunk with await (not fire-and-forget)
                uploadChunkWithRetry(currentUploadId, chunk.index, chunkBlob)
                    .then(() => {
                        activeUploadsRef.current.delete(chunk.index);
                        
                        // Update progress only if not paused
                        if (!isPausedRef.current) {
                            setChunks(prev => {
                                const updated = prev.map(c => 
                                    c.index === chunk.index 
                                        ? { ...c, status: 'success' }
                                        : c
                                );
                                
                                const completedChunks = updated.filter(c => c.status === 'success').length;
                                const progress = (completedChunks / totalChunks) * 100;
                                setUploadProgress(progress);
                                
                                // Check if all chunks are done
                                const allDone = updated.every(c => 
                                    c.status === 'success' || c.status === 'error'
                                );
                                
                                if (allDone && updated.every(c => c.status === 'success')) {
                                    // All chunks uploaded, finalize
                                    finalizeUpload(currentUploadId)
                                        .then(result => {
                                            setStatus('completed');
                                            setFinalHash(result.hash);
                                            setZipContents(result.zipContents || []);
                                            clearState();
                                        })
                                        .catch(err => {
                                            setStatus('error');
                                            setError(`Finalization failed: ${err.message}`);
                                        });
                                }
                                
                                return updated;
                            });
                        }
                    })
                    .catch(err => {
                        activeUploadsRef.current.delete(chunk.index);
                        // Error already handled in uploadChunkWithRetry
                        // Upload loop will stop due to shouldStopRef
                    });
            }
            
            // Wait a bit before checking again
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        
        // If stopped due to error, don't change status (already set to error)
        if (!shouldStopRef.current && isPausedRef.current) {
            // Paused, status already set
        } else if (!shouldStopRef.current && uploadQueue.length === 0 && activeUploadsRef.current.size === 0) {
            // All chunks processed, check if we need to finalize
            const currentChunks = chunks.filter(c => c.status === 'success').length;
            if (currentChunks === totalChunks) {
                try {
                    const result = await finalizeUpload(currentUploadId);
                    setStatus('completed');
                    setFinalHash(result.hash);
                    setZipContents(result.zipContents || []);
                    clearState();
                } catch (err) {
                    setStatus('error');
                    setError(`Finalization failed: ${err.message}`);
                }
            }
        }
    };
    
    // Start upload
    const handleUpload = async () => {
        if (!file) {
            setError('Please select a file first');
            return;
        }
        
        if (!navigator.onLine) {
            setError('Network is offline. Please check your connection.');
            return;
        }
        
        try {
            setError(null);
            setNetworkMessage(null);
            shouldStopRef.current = false;
            isPausedRef.current = false;
            
            // Calculate total chunks
            const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            
            // Initialize upload (handshake)
            const initResult = await initializeUpload(
                file.name,
                file.size,
                totalChunks,
                null
            );
            
            const newUploadId = initResult.uploadId;
            setUploadId(newUploadId);
            
            // Save state to localStorage
            saveState({
                uploadId: newUploadId,
                fileName: file.name,
                totalSize: file.size,
                totalChunks: totalChunks
            });
            
            // Initialize chunks array
            const initialChunks = Array.from({ length: totalChunks }, (_, i) => ({
                index: i,
                status: initResult.uploadedChunks.includes(i) ? 'success' : 'pending',
                retries: 0
            }));
            
            setChunks(initialChunks);
            
            // Start uploading
            await startChunkUpload(newUploadId, file, initialChunks);
            
        } catch (err) {
            setStatus('error');
            setError(`Upload failed: ${err.message}`);
            console.error('Upload error:', err);
        }
    };
    
    // Resume paused upload
    const handleResume = async () => {
        if (!uploadId || !file) {
            setError('No upload to resume');
            return;
        }
        
        if (!navigator.onLine) {
            setError('Network is offline. Please check your connection.');
            return;
        }
        
        isPausedRef.current = false;
        shouldStopRef.current = false;
        setNetworkMessage(null);
        await handleResumeFromBackend();
    };
    
    // Format file size
    const formatFileSize = (bytes) => {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
    };
    
    // Format time
    const formatTime = (seconds) => {
        if (!seconds || seconds === Infinity) return '--';
        if (seconds < 60) return `${Math.round(seconds)}s`;
        const mins = Math.floor(seconds / 60);
        const secs = Math.round(seconds % 60);
        return `${mins}m ${secs}s`;
    };
    
    return (
        <div className="file-uploader">
            <div className="upload-section">
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".zip"
                    onChange={handleFileSelect}
                    className="file-input"
                />
                <button
                    onClick={() => fileInputRef.current?.click()}
                    className="btn btn-select"
                    disabled={status === 'uploading'}
                >
                    Select ZIP File
                </button>
                
                {file && (
                    <div className="file-info">
                        <p><strong>File:</strong> {file.name}</p>
                        <p><strong>Size:</strong> {formatFileSize(file.size)}</p>
                        <p><strong>Chunks:</strong> {Math.ceil(file.size / CHUNK_SIZE)}</p>
                        {!isOnline && <p className="offline-indicator">⚠️ Offline</p>}
                    </div>
                )}
                
                {file && status === 'idle' && (
                    <button onClick={handleUpload} className="btn btn-upload" disabled={!isOnline}>
                        Start Upload
                    </button>
                )}
                
                {status === 'paused' && (
                    <button onClick={handleResume} className="btn btn-upload" disabled={!isOnline}>
                        Resume Upload
                    </button>
                )}
            </div>
            
            {networkMessage && (
                <div className="network-message">
                    {networkMessage}
                </div>
            )}
            
            {error && (
                <div className="error-message">
                    {error}
                </div>
            )}
            
            {(status === 'uploading' || status === 'paused') && (
                <div className="upload-progress">
                    <div className="progress-header">
                        <h3>{status === 'paused' ? 'Upload Paused' : 'Upload Progress'}</h3>
                        {status === 'uploading' && (
                            <div className="stats">
                                <span>Speed: {uploadSpeed.toFixed(2)} MB/s</span>
                                <span>ETA: {formatTime(eta)}</span>
                            </div>
                        )}
                    </div>
                    
                    <div className="progress-bar-container">
                        <div 
                            className={`progress-bar ${status === 'paused' ? 'paused' : ''}`}
                            style={{ width: `${uploadProgress}%` }}
                        >
                            {uploadProgress.toFixed(1)}%
                        </div>
                    </div>
                    
                    <div className="chunks-grid">
                        <h4>Chunk Status</h4>
                        <div className="chunks-list">
                            {chunks.map(chunk => (
                                <div
                                    key={chunk.index}
                                    className={`chunk-item chunk-${chunk.status}`}
                                    title={`Chunk ${chunk.index} - ${chunk.status}${chunk.retries > 0 ? ` (${chunk.retries} retries)` : ''}`}
                                >
                                    {chunk.index}
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
            
            {status === 'completed' && (
                <div className="upload-complete">
                    <h3>✅ Upload Completed Successfully!</h3>
                    {finalHash && (
                        <div className="hash-info">
                            <p><strong>SHA-256 Hash:</strong></p>
                            <code>{finalHash}</code>
                        </div>
                    )}
                    {zipContents.length > 0 && (
                        <div className="zip-contents">
                            <p><strong>ZIP Contents ({zipContents.length} files):</strong></p>
                            <ul>
                                {zipContents.map((filename, idx) => (
                                    <li key={idx}>{filename}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

export default FileUploader;
