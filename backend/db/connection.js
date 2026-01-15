const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
    host: process.env.DB_HOST || 'upload-mysql',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || 'uploaduser',
    password: process.env.DB_PASSWORD || 'uploadpass',
    database: process.env.DB_NAME || 'fileupload',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0
});

// Test connection
pool.getConnection()
    .then(connection => {
        console.log('✅ Database connected successfully');
        connection.release();
    })
    .catch(err => {
        console.error('❌ Database connection failed:', err.message);
        // Retry connection after 5 seconds
        setTimeout(() => {
            console.log('Retrying database connection...');
        }, 5000);
    });

module.exports = pool;
