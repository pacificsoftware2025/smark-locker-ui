import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import multer from 'multer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MEDIA_UPLOAD_ROOT = path.resolve(__dirname, '../../uploads/media');
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB

const ALLOWED_MEDIA_MIMES = {
  'image/jpeg': { mediaType: 'image', ext: '.jpg' },
  'image/jpg': { mediaType: 'image', ext: '.jpg' },
  'image/png': { mediaType: 'image', ext: '.png' },
  'image/webp': { mediaType: 'image', ext: '.webp' },
  'video/mp4': { mediaType: 'video', ext: '.mp4' },
  'video/webm': { mediaType: 'video', ext: '.webm' },
};

export function ensureMediaUploadDir() {
  if (!fs.existsSync(MEDIA_UPLOAD_ROOT)) {
    fs.mkdirSync(MEDIA_UPLOAD_ROOT, { recursive: true });
  }
  return MEDIA_UPLOAD_ROOT;
}

export function getMediaTypeInfo(mimeType) {
  const clean = String(mimeType || '').trim().toLowerCase();
  return ALLOWED_MEDIA_MIMES[clean] || null;
}

export function safeDeleteUploadedFile(fileName) {
  if (!fileName) return;
  try {
    const cleanName = path.basename(String(fileName));
    if (!cleanName || cleanName === '.' || cleanName === '..') return;
    const fullPath = path.join(MEDIA_UPLOAD_ROOT, cleanName);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn('[MediaStorage] Failed to delete media file:', err.message);
  }
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const dir = ensureMediaUploadDir();
      cb(null, dir);
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    const info = getMediaTypeInfo(file.mimetype);
    const ext = info ? info.ext : '';
    const rand = crypto.randomBytes(8).toString('hex');
    const prefix = info && info.mediaType === 'video' ? 'vid' : 'img';
    cb(null, `${prefix}-${Date.now()}-${rand}${ext}`);
  },
});

const rawUpload = multer({
  storage,
  limits: {
    fileSize: MAX_VIDEO_BYTES,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const info = getMediaTypeInfo(file.mimetype);
    if (!info) {
      const err = new Error('Unsupported file type. Allowed: JPG, PNG, WebP images or MP4, WebM videos.');
      err.statusCode = 400;
      cb(err);
      return;
    }
    cb(null, true);
  },
}).single('file');

export function handleSingleMediaUpload(req, res, next) {
  rawUpload(req, res, (err) => {
    if (err) {
      if (req.file && req.file.filename) {
        safeDeleteUploadedFile(req.file.filename);
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          success: false,
          message: 'File exceeds maximum upload limit (5 MB for images, 50 MB for videos).',
        });
      }
      const status = err.statusCode || 400;
      return res.status(status).json({
        success: false,
        message: err.message || 'Invalid media upload.',
      });
    }

    if (req.file) {
      const info = getMediaTypeInfo(req.file.mimetype);
      if (info && info.mediaType === 'image' && req.file.size > MAX_IMAGE_BYTES) {
        safeDeleteUploadedFile(req.file.filename);
        return res.status(400).json({
          success: false,
          message: 'Images must be 5 MB or smaller.',
        });
      }
    }

    next();
  });
}
