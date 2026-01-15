# Large File Upload System

A production-ready, fault-tolerant large file upload system built with React.js, Node.js (Express), and MySQL. Supports chunked uploads, resumability, and streaming I/O for files larger than 1GB.

## Features

- ✅ **Chunked Uploads**: Files are split into 5MB chunks for efficient transfer
- ✅ **Resume Capability**: Automatically resumes uploads after page refresh or network failure
- ✅ **Concurrent Uploads**: Uploads up to 3 chunks simultaneously
- ✅ **Retry Logic**: Automatic retry with exponential backoff (1s → 2s → 4s)
- ✅ **Streaming I/O**: Never loads full file into memory
- ✅ **Idempotency**: Safe to upload the same chunk multiple times
- ✅ **Atomic Finalization**: Prevents double finalization using database transactions
- ✅ **SHA-256 Hashing**: Computes file hash using streaming
- ✅ **ZIP Inspection**: Lists top-level files in ZIP without extracting
- ✅ **Progress Tracking**: Real-time progress bar, upload speed, and ETA
- ✅ **Chunk Status Grid**: Visual representation of each chunk's status

## Architecture

### Frontend (React)
- **File Selection**: User selects ZIP file
- **Chunking**: Uses `Blob.slice()` to split file into 5MB chunks
- **Upload Queue**: Manages concurrent uploads (max 3 simultaneous)
- **State Persistence**: Saves upload state to localStorage for resume
- **Retry Logic**: Implements exponential backoff for failed chunks
- **UI Components**: Progress bar, chunk grid, speed/ETA display

### Backend (Node.js/Express)
- **Streaming I/O**: Uses `fs.createWriteStream` with byte offsets
- **Database**: MySQL stores upload metadata and chunk status
- **Idempotency**: Checks chunk status before writing
- **Atomic Finalization**: Uses database transactions with row locking
- **Hash Computation**: Streams file to compute SHA-256 hash
- **ZIP Inspection**: Uses `yauzl` library for streaming ZIP reading
- **Cleanup**: Automatic cleanup of abandoned uploads

### Database (MySQL)
- **uploads table**: Tracks upload sessions
- **chunks table**: Tracks individual chunk uploads
- **Foreign Keys**: Ensures data integrity
- **Indexes**: Optimized for resume queries

## Project Structure

```
.
├── backend/
│   ├── db/
│   │   ├── connection.js       # MySQL connection pool
│   │   └── schema.sql           # Database schema
│   ├── routes/
│   │   └── uploadRoutes.js      # API routes
│   ├── services/
│   │   └── uploadService.js     # Business logic
│   ├── utils/
│   │   └── fileUtils.js         # File utilities (hash, ZIP inspection)
│   ├── uploads/                 # Upload directory (created automatically)
│   ├── server.js                # Express server
│   ├── package.json
│   └── Dockerfile
├── frontend/
│   ├── public/
│   │   └── index.html
│   ├── src/
│   │   ├── components/
│   │   │   ├── FileUploader.js  # Main upload component
│   │   │   └── FileUploader.css
│   │   ├── services/
│   │   │   └── uploadAPI.js     # API client
│   │   ├── App.js
│   │   ├── App.css
│   │   ├── index.js
│   │   └── index.css
│   ├── package.json
│   ├── Dockerfile
│   └── nginx.conf
├── docker-compose.yml
└── README.md
```

## API Endpoints

### POST `/api/upload/initialize`
Initialize upload session (handshake).

**Request Body:**
```json
{
  "filename": "example.zip",
  "totalSize": 1073741824,
  "totalChunks": 205,
  "optionalHash": null
}
```

**Response:**
```json
{
  "uploadId": "uuid-here",
  "uploadedChunks": []
}
```

### GET `/api/upload/resume/:uploadId`
Resume upload - get already uploaded chunks.

**Response:**
```json
{
  "uploadId": "uuid-here",
  "filename": "example.zip",
  "totalSize": 1073741824,
  "totalChunks": 205,
  "status": "UPLOADING",
  "uploadedChunks": [0, 1, 2, 5, 10]
}
```

### POST `/api/upload/chunk/:uploadId/:chunkIndex`
Upload a single chunk.

**Request:** `multipart/form-data` with `chunk` field

**Response:**
```json
{
  "success": true,
  "alreadyReceived": false
}
```

### POST `/api/upload/finalize/:uploadId`
Finalize upload - verify all chunks, compute hash, inspect ZIP.

**Response:**
```json
{
  "success": true,
  "hash": "sha256-hash-here",
  "zipContents": ["file1.txt", "file2.txt"],
  "finalPath": "/app/uploads/uuid_example.zip"
}
```

### GET `/api/upload/status/:uploadId`
Get upload status and progress.

**Response:**
```json
{
  "uploadId": "uuid-here",
  "filename": "example.zip",
  "totalSize": 1073741824,
  "totalChunks": 205,
  "receivedChunks": 150,
  "status": "UPLOADING",
  "progress": 73.17
}
```

## Chunk Upload Logic

### Chunking Strategy
- Files are split into **5MB chunks** using `Blob.slice()`
- Chunk boundaries: `start = chunkIndex × 5MB`, `end = min(start + 5MB, fileSize)`
- Last chunk may be smaller than 5MB

### Upload Flow
1. **Handshake**: Frontend sends file metadata, backend creates upload record
2. **Chunk Upload**: Frontend uploads chunks with concurrency limit of 3
3. **Idempotency**: Backend checks if chunk already received before writing
4. **Offset Writing**: Each chunk is written at correct byte offset: `offset = chunkIndex × chunkSize`
5. **Finalization**: When all chunks received, backend verifies, computes hash, inspects ZIP

### Resume Mechanism

**Frontend:**
- Saves upload state to `localStorage` (uploadId, filename, size, totalChunks)
- On page load, checks for saved state
- Calls `/resume/:uploadId` to get already uploaded chunks
- Skips uploading chunks that are already received

**Backend:**
- Stores chunk status in MySQL (`chunks` table)
- Resume endpoint returns list of `chunk_index` values with status `RECEIVED`
- Chunks are written at correct offsets, so out-of-order uploads work correctly

**Recovery After Backend Restart:**
- Database persists chunk status
- File chunks are written to disk at correct offsets
- On resume, backend can verify which chunks exist by checking database
- Missing chunks can be re-uploaded without corruption

## Hashing & Integrity Checks

### SHA-256 Hash Computation
- Uses Node.js `crypto` module with streaming
- Reads file in chunks using `fs.createReadStream`
- Updates hash incrementally without loading full file into memory
- Computed during finalization after all chunks are received

### Integrity Verification
- **File Size Check**: Verifies final file size matches expected `totalSize`
- **Chunk Count Check**: Verifies all chunks are marked as `RECEIVED` in database
- **Hash Verification**: SHA-256 hash can be used to verify file integrity

## Trade-offs Made

### Memory Efficiency
- ✅ **Streaming I/O**: Never loads full file into memory
- ✅ **Chunk Buffering**: Only one chunk (5MB) in memory at a time
- ⚠️ **Trade-off**: Slightly slower than in-memory operations, but necessary for large files

### Concurrency
- ✅ **Limited Concurrency**: Max 3 simultaneous uploads prevents overwhelming server
- ⚠️ **Trade-off**: Lower concurrency = slower upload, but more stable

### Resume Capability
- ✅ **Database Persistence**: Chunk status stored in MySQL
- ✅ **localStorage**: Frontend state saved for quick resume
- ⚠️ **Trade-off**: Requires database, but enables robust resume

### Atomic Finalization
- ✅ **Database Transactions**: Uses `FOR UPDATE` lock to prevent double finalization
- ⚠️ **Trade-off**: Slightly more complex, but ensures correctness

## Edge Cases Handled

1. **Out-of-Order Chunks**: Chunks written at correct offsets, order doesn't matter
2. **Duplicate Chunks**: Idempotency check prevents overwriting
3. **Network Failures**: Retry logic with exponential backoff
4. **Page Refresh**: Resume from localStorage and database
5. **Backend Restart**: Database persists state, file chunks on disk
6. **Simultaneous Finalization**: Database row locking prevents double finalization
7. **Abandoned Uploads**: Cleanup job removes uploads older than 7 days

## Running the Application

### Prerequisites
- Docker and Docker Compose installed
- At least 2GB free disk space for uploads

### Quick Start

1. **Clone the repository** (if applicable)

2. **Start all services:**
```bash
docker-compose up --build
```

3. **Initialize database** (first time only):
```bash
# Connect to MySQL container
docker exec -it upload-mysql mysql -u uploaduser -puploadpass fileupload

# Run schema
source /path/to/schema.sql
# Or copy schema.sql content and paste in MySQL console
```

Alternatively, you can copy the schema file into the container:
```bash
docker cp backend/db/schema.sql upload-mysql:/tmp/schema.sql
docker exec -it upload-mysql mysql -u uploaduser -puploadpass fileupload < /tmp/schema.sql
```

4. **Access the application:**
- Frontend: http://localhost:3000
- Backend API: http://localhost:3001
- MySQL: localhost:3306

### Environment Variables

**Backend** (`.env` or docker-compose.yml):
```env
NODE_ENV=production
PORT=3001
DB_HOST=mysql
DB_PORT=3306
DB_USER=uploaduser
DB_PASSWORD=uploadpass
DB_NAME=fileupload
UPLOAD_DIR=/app/uploads
```

**Frontend** (docker-compose.yml):
```env
REACT_APP_API_URL=http://localhost:3001
```

### Development Mode

**Backend:**
```bash
cd backend
npm install
npm run dev
```

**Frontend:**
```bash
cd frontend
npm install
npm start
```

**MySQL:**
```bash
docker run -d \
  --name upload-mysql \
  -e MYSQL_ROOT_PASSWORD=rootpassword \
  -e MYSQL_DATABASE=fileupload \
  -e MYSQL_USER=uploaduser \
  -e MYSQL_PASSWORD=uploadpass \
  -p 3306:3306 \
  mysql:8.0
```

Then run the schema.sql file to create tables.

## Testing

### Simulate Network Failures
Set environment variable in backend:
```env
SIMULATE_FAILURE=true
```
This will cause 30% of chunk uploads to fail (for testing retry logic).

### Test Resume Functionality
1. Start an upload
2. Refresh the page mid-upload
3. Upload should resume automatically

### Test Large Files
1. Create a ZIP file larger than 1GB
2. Upload it through the UI
3. Monitor progress, speed, and ETA
4. Verify final hash matches

## Future Improvements

1. **Client-Side Hashing**: Compute file hash on frontend before upload for integrity verification
2. **Pause/Resume UI**: Add explicit pause/resume buttons
3. **Upload History**: Show list of previous uploads
4. **File Validation**: Validate ZIP file structure before finalization
5. **Compression**: Optionally compress chunks before upload
6. **CDN Integration**: Store final files in cloud storage (S3, etc.)
7. **WebSocket Updates**: Real-time progress updates via WebSocket
8. **Multi-File Upload**: Support uploading multiple files simultaneously
9. **Chunk Size Configuration**: Make chunk size configurable
10. **Rate Limiting**: Add rate limiting to prevent abuse

## Troubleshooting

### Database Connection Issues
- Check MySQL container is running: `docker ps`
- Verify credentials in docker-compose.yml
- Check MySQL logs: `docker logs upload-mysql`

### Upload Failures
- Check backend logs: `docker logs upload-backend`
- Verify upload directory has write permissions
- Check disk space: `df -h`

### Frontend Not Loading
- Check frontend logs: `docker logs upload-frontend`
- Verify API URL in environment variables
- Check browser console for errors

## License

MIT License - feel free to use this project for your own purposes.

## Contributing

Contributions welcome! Please open an issue or submit a pull request.
