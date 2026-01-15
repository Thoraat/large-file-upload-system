const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const uploadRoutes = require('./routes/uploadRoutes');
const { ensureUploadDir } = require('./utils/fileUtils');
const { cleanupAbandonedUploads } = require('./services/uploadService');

const app = express();
const PORT = process.env.PORT || 3001;
const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Ensure upload directory exists
ensureUploadDir(UPLOAD_DIR).catch(err => {
    console.error('Failed to create upload directory:', err);
});

// Routes
app.use('/api/upload', uploadRoutes);

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Error handling middleware
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
});

// Cleanup abandoned uploads every hour
setInterval(async () => {
    try {
        const count = await cleanupAbandonedUploads(7);
        if (count > 0) {
            console.log(`Cleaned up ${count} abandoned upload(s)`);
        }
    } catch (err) {
        console.error('Cleanup error:', err);
    }
}, 60 * 60 * 1000); // 1 hour

// Start server
app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📁 Upload directory: ${UPLOAD_DIR}`);
});
