# Quick Start Guide

## Prerequisites
- Docker and Docker Compose installed
- At least 2GB free disk space

## Steps to Run

1. **Start all services:**
```bash
docker-compose up --build
```

2. **Wait for services to be ready:**
   - MySQL will initialize automatically with the schema
   - Backend will start on port 3001
   - Frontend will start on port 3000

3. **Access the application:**
   - Open browser: http://localhost:3000
   - Select a ZIP file (>1GB recommended for testing)
   - Click "Start Upload"
   - Monitor progress in real-time

## Testing Resume Functionality

1. Start an upload
2. Refresh the page mid-upload
3. Select the same file again
4. Upload will automatically resume from where it left off

## Stopping Services

```bash
docker-compose down
```

To remove volumes (deletes database data):
```bash
docker-compose down -v
```

## Viewing Logs

```bash
# All services
docker-compose logs -f

# Specific service
docker-compose logs -f backend
docker-compose logs -f frontend
docker-compose logs -f mysql
```

## Troubleshooting

### Database not initializing
If the database schema doesn't initialize automatically:
```bash
docker exec -it upload-mysql mysql -u uploaduser -puploadpass fileupload < backend/db/schema.sql
```

### Port already in use
Change ports in `docker-compose.yml`:
- Frontend: Change `3000:3000` to `3002:3000`
- Backend: Change `3001:3001` to `3003:3001`
- MySQL: Change `3306:3306` to `3307:3306`

### Out of disk space
Uploads are stored in `backend/uploads/`. Clean up old files:
```bash
docker exec -it upload-backend rm -rf /app/uploads/*
```
