package com.lockerui;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.graphics.YuvImage;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.hardware.usb.UsbDevice;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Log;
import android.util.Size;
import android.view.Surface;
import android.view.TextureView;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.facebook.react.bridge.ReactApplicationContext;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;
import com.herohan.uvcapp.CameraHelper;
import com.herohan.uvcapp.ICameraHelper;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class FaceScanPreviewView extends FrameLayout implements TextureView.SurfaceTextureListener {
    private static final String TAG = "FaceScanPreviewView";
    private static final int REQUEST_CAMERA_PERMISSION = 2001;
    private static final int SCAN_FRAME_COUNT = 3;
    private static final int MAX_LIVENESS_ATTEMPTS = 45;
    private static final long SCAN_FRAME_DELAY_MS = 120L;
    private static final float EYE_CLOSED_THRESHOLD = 0.25f;
    private static final float EYE_OPEN_THRESHOLD = 0.75f;

    private static class LivenessScanSession {
        final List<float[]> collected = new ArrayList<>();
        volatile boolean sawEyesOpenBeforeBlink = false;
        volatile boolean sawBlinkClosed = false;
        volatile boolean sawBlinkReopen = false;
        volatile boolean completed = false;
    }

    public interface EmbeddingResultCallback {
        void onSuccess(float[] embedding, String cameraMode);
        void onError(String message);
    }

    private final ReactApplicationContext reactContext;
    private final TextureView textureView;
    private final Handler mainHandler;
    private final ExecutorService backgroundExecutor;

    private CameraManager cameraManager;
    private String[] cameraIds = new String[0];
    private int currentCameraIdx = 0;
    private CameraDevice cameraDevice;
    private CameraCaptureSession captureSession;
    private ImageReader imageReader;
    private HandlerThread cameraThread;
    private Handler cameraHandler;
    private Size previewSize = new Size(640, 480);
    private int sensorOrientation = 0;
    private int currentLensFacing = CameraCharacteristics.LENS_FACING_EXTERNAL;
    private boolean surfaceReady = false;
    private boolean singleStreamMode = false;

    private ICameraHelper uvcHelper;
    private Surface uvcSurface;
    private boolean usingUvcMode = false;
    private boolean isCameraReady = false;
    private String activeCameraLabel = "Initializing...";

    private FaceDetector faceDetector;
    private FaceEmbedder faceEmbedder;

    private final Object frameLock = new Object();
    private FrameBitmapCallback pendingFrameCallback = null;
    private final AtomicBoolean isCaptureInProgress = new AtomicBoolean(false);
    private volatile LivenessScanSession activeSession = null;

    private interface FrameBitmapCallback {
        void onFrame(Bitmap bitmap);
    }

    private static void recycleBitmapSafely(Bitmap bitmap) {
        if (bitmap != null && !bitmap.isRecycled()) {
            bitmap.recycle();
        }
    }

    private void releaseSessionLock(LivenessScanSession session) {
        if (session != null) {
            session.completed = true;
        }
        synchronized (frameLock) {
            pendingFrameCallback = null;
        }
        if (activeSession == session) {
            activeSession = null;
            isCaptureInProgress.set(false);
        } else if (session == null) {
            activeSession = null;
            isCaptureInProgress.set(false);
        }
    }

    public FaceScanPreviewView(@NonNull ReactApplicationContext context) {
        super(context);
        this.reactContext = context;
        this.mainHandler = new Handler(Looper.getMainLooper());
        this.backgroundExecutor = Executors.newSingleThreadExecutor();
        this.cameraManager = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);

        this.textureView = new TextureView(context);
        this.textureView.setLayoutParams(new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        this.textureView.setSurfaceTextureListener(this);
        addView(this.textureView);

        FaceDetectorOptions options = new FaceDetectorOptions.Builder()
                .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_ACCURATE)
                .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
                .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
                .setMinFaceSize(0.15f)
                .build();
        this.faceDetector = FaceDetection.getClient(options);

        try {
            this.faceEmbedder = new FaceEmbedder(context);
        } catch (Exception e) {
            Log.e(TAG, "Failed to load MobileFaceNet model", e);
        }

        FaceScanModule.setActivePreviewView(this);
    }

    public boolean isReady() {
        return isCameraReady;
    }

    public String getActiveCameraLabel() {
        return activeCameraLabel;
    }

    private void startCameraThread() {
        if (cameraThread == null) {
            cameraThread = new HandlerThread("FaceScanCam2");
            cameraThread.start();
            cameraHandler = new Handler(cameraThread.getLooper());
        }
    }

    private void stopCameraThread() {
        if (cameraThread != null) {
            cameraThread.quitSafely();
            try {
                cameraThread.join();
            } catch (InterruptedException ignored) {
            }
            cameraThread = null;
            cameraHandler = null;
        }
    }

    private void loadCameraIds() {
        try {
            if (cameraManager != null) {
                cameraIds = cameraManager.getCameraIdList();
            }
        } catch (Exception e) {
            cameraIds = new String[0];
        }

        if (cameraIds.length > 0) {
            for (int i = 0; i < cameraIds.length; i++) {
                try {
                    CameraCharacteristics chars = cameraManager.getCameraCharacteristics(cameraIds[i]);
                    Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
                    if (facing != null && (facing == CameraCharacteristics.LENS_FACING_EXTERNAL
                            || facing == CameraCharacteristics.LENS_FACING_FRONT)) {
                        currentCameraIdx = i;
                        break;
                    }
                } catch (Exception ignored) {
                }
            }
        }
    }

    @Override
    public void onSurfaceTextureAvailable(@NonNull SurfaceTexture surface, int width, int height) {
        surfaceReady = true;
        startCameraThread();
        loadCameraIds();

        if (ContextCompat.checkSelfPermission(reactContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Activity activity = reactContext.getCurrentActivity();
            if (activity != null) {
                ActivityCompat.requestPermissions(activity, new String[]{Manifest.permission.CAMERA}, REQUEST_CAMERA_PERMISSION);
            }
            // Start USB UVC immediately as fallback while/if Camera2 permission is not granted
            startUsbUvcCamera();
        } else if (cameraIds.length > 0) {
            openCamera2();
        } else {
            startUsbUvcCamera();
        }
    }

    @Override
    public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
    }

    @Override
    public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture surface) {
        surfaceReady = false;
        releaseAllCameras();
        stopCameraThread();
        return true;
    }

    @Override
    public void onSurfaceTextureUpdated(@NonNull SurfaceTexture surface) {
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        releaseSessionLock(activeSession);
        FaceScanModule.clearActivePreviewView(this);
        releaseAllCameras();
        stopCameraThread();
        if (faceDetector != null) {
            faceDetector.close();
            faceDetector = null;
        }
        if (faceEmbedder != null) {
            faceEmbedder.close();
            faceEmbedder = null;
        }
        backgroundExecutor.shutdown();
    }

    public void switchCameraMode() {
        if (!usingUvcMode) {
            startUsbUvcCamera();
        } else {
            usingUvcMode = false;
            loadCameraIds();
            if (cameraIds.length > 0) {
                currentCameraIdx = (currentCameraIdx + 1) % cameraIds.length;
                openCamera2();
            } else {
                startUsbUvcCamera();
            }
        }
    }

    public void releaseAllCameras() {
        closeCamera2();
        releaseUsbUvcCamera();
    }

    private void startUsbUvcCamera() {
        closeCamera2();
        releaseUsbUvcCamera();
        usingUvcMode = true;
        isCameraReady = false;
        activeCameraLabel = "Connecting USB Camera...";

        try {
            uvcHelper = new CameraHelper();
            uvcHelper.setStateCallback(new ICameraHelper.StateCallback() {
                @Override
                public void onAttach(UsbDevice device) {
                    if (uvcHelper != null) {
                        uvcHelper.selectDevice(device);
                    }
                }

                @Override
                public void onDeviceOpen(UsbDevice device, boolean isFirstOpen) {
                    if (uvcHelper != null) {
                        uvcHelper.openCamera();
                    }
                }

                @Override
                public void onCameraOpen(UsbDevice device) {
                    if (uvcHelper == null) return;
                    uvcHelper.startPreview();
                    SurfaceTexture st = textureView.getSurfaceTexture();
                    if (st != null) {
                        com.serenegiant.usb.Size sz = uvcHelper.getPreviewSize();
                        if (sz != null) {
                            st.setDefaultBufferSize(sz.width, sz.height);
                            activeCameraLabel = "USB UVC (" + sz.width + "x" + sz.height + ")";
                        } else {
                            st.setDefaultBufferSize(640, 480);
                            activeCameraLabel = "USB UVC (640x480)";
                        }
                        uvcSurface = new Surface(st);
                        uvcHelper.addSurface(uvcSurface, false);
                    }
                    isCameraReady = true;
                }

                @Override
                public void onCameraClose(UsbDevice device) {
                    isCameraReady = false;
                    if (uvcHelper != null && uvcSurface != null) {
                        uvcHelper.removeSurface(uvcSurface);
                    }
                }

                @Override
                public void onDeviceClose(UsbDevice device) {
                }

                @Override
                public void onDetach(UsbDevice device) {
                    isCameraReady = false;
                }

                @Override
                public void onCancel(UsbDevice device) {
                    isCameraReady = false;
                    activeCameraLabel = "USB permission denied";
                }
            });

            List<UsbDevice> attached = uvcHelper.getDeviceList();
            if (attached != null && !attached.isEmpty()) {
                uvcHelper.selectDevice(attached.get(0));
            }
        } catch (Throwable t) {
            Log.e(TAG, "USB UVC init failed", t);
            activeCameraLabel = "USB UVC Error";
        }
    }

    private void releaseUsbUvcCamera() {
        if (uvcHelper != null) {
            try {
                if (uvcSurface != null) {
                    uvcHelper.removeSurface(uvcSurface);
                }
            } catch (Exception ignored) {
            }
            try {
                uvcHelper.release();
            } catch (Exception ignored) {
            }
            uvcHelper = null;
        }
        if (uvcSurface != null) {
            try {
                uvcSurface.release();
            } catch (Exception ignored) {
            }
            uvcSurface = null;
        }
    }

    private void closeCamera2() {
        isCameraReady = false;
        if (captureSession != null) {
            try {
                captureSession.close();
            } catch (Exception ignored) {
            }
            captureSession = null;
        }
        if (cameraDevice != null) {
            try {
                cameraDevice.close();
            } catch (Exception ignored) {
            }
            cameraDevice = null;
        }
        if (imageReader != null) {
            try {
                imageReader.close();
            } catch (Exception ignored) {
            }
            imageReader = null;
        }
    }

    private Size chooseBestSize(Size[] sizes, int targetW, int targetH) {
        if (sizes == null || sizes.length == 0) return new Size(640, 480);
        Size best = sizes[0];
        int bestDiff = Integer.MAX_VALUE;
        for (Size s : sizes) {
            int diff = Math.abs(s.getWidth() - targetW) + Math.abs(s.getHeight() - targetH);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = s;
            }
        }
        return best;
    }

    private void openCamera2() {
        closeCamera2();
        singleStreamMode = false;
        if (cameraManager == null || cameraIds.length == 0) {
            startUsbUvcCamera();
            return;
        }

        if (currentCameraIdx >= cameraIds.length) {
            currentCameraIdx = 0;
        }
        final String camId = cameraIds[currentCameraIdx];

        try {
            CameraCharacteristics chars = cameraManager.getCameraCharacteristics(camId);
            Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
            currentLensFacing = (facing != null) ? facing : CameraCharacteristics.LENS_FACING_EXTERNAL;
            Integer ori = chars.get(CameraCharacteristics.SENSOR_ORIENTATION);
            sensorOrientation = (ori != null) ? ori : 0;

            StreamConfigurationMap map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (map != null) {
                previewSize = chooseBestSize(map.getOutputSizes(SurfaceTexture.class), 640, 480);
            } else {
                previewSize = new Size(640, 480);
            }

            if (ContextCompat.checkSelfPermission(reactContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                startUsbUvcCamera();
                return;
            }

            cameraManager.openCamera(camId, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(@NonNull CameraDevice device) {
                    cameraDevice = device;
                    createCamera2Session(camId, false);
                }

                @Override
                public void onDisconnected(@NonNull CameraDevice device) {
                    device.close();
                    cameraDevice = null;
                    isCameraReady = false;
                }

                @Override
                public void onError(@NonNull CameraDevice device, int error) {
                    device.close();
                    cameraDevice = null;
                    isCameraReady = false;
                    mainHandler.post(() -> startUsbUvcCamera());
                }
            }, cameraHandler);
        } catch (Exception e) {
            Log.w(TAG, "Camera2 blocked/failed, switching to USB UVC bypass", e);
            startUsbUvcCamera();
        }
    }

    private void createCamera2Session(String camId, boolean previewOnlyFallback) {
        if (cameraDevice == null || !surfaceReady) return;
        SurfaceTexture texture = textureView.getSurfaceTexture();
        if (texture == null) return;

        texture.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
        Surface previewSurface = new Surface(texture);

        List<Surface> targets = new ArrayList<>();
        targets.add(previewSurface);

        if (!previewOnlyFallback) {
            imageReader = ImageReader.newInstance(previewSize.getWidth(), previewSize.getHeight(), ImageFormat.YUV_420_888, 2);
            imageReader.setOnImageAvailableListener(reader -> {
                Image img = null;
                try {
                    img = reader.acquireLatestImage();
                    if (img == null) return;
                    FrameBitmapCallback cb;
                    synchronized (frameLock) {
                        cb = pendingFrameCallback;
                        if (cb != null) {
                            pendingFrameCallback = null;
                        }
                    }
                    if (cb != null) {
                        Bitmap bmp = yuv420ImageToBitmap(img);
                        cb.onFrame(bmp);
                    }
                } catch (Exception e) {
                    Log.w(TAG, "ImageReader frame error", e);
                } finally {
                    if (img != null) img.close();
                }
            }, cameraHandler);
            targets.add(imageReader.getSurface());
        } else {
            singleStreamMode = true;
        }

        try {
            final CaptureRequest.Builder builder = cameraDevice.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            builder.addTarget(previewSurface);
            if (!previewOnlyFallback && imageReader != null) {
                builder.addTarget(imageReader.getSurface());
            }

            cameraDevice.createCaptureSession(targets, new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(@NonNull CameraCaptureSession session) {
                    if (cameraDevice == null) return;
                    captureSession = session;
                    try {
                        builder.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
                        session.setRepeatingRequest(builder.build(), null, cameraHandler);
                        isCameraReady = true;
                        activeCameraLabel = "Camera2 ID " + camId + " (" + previewSize.getWidth() + "x" + previewSize.getHeight() + ")";
                    } catch (CameraAccessException e) {
                        Log.w(TAG, "setRepeatingRequest error", e);
                    }
                }

                @Override
                public void onConfigureFailed(@NonNull CameraCaptureSession session) {
                    if (!previewOnlyFallback) {
                        if (imageReader != null) {
                            imageReader.close();
                            imageReader = null;
                        }
                        createCamera2Session(camId, true);
                    } else {
                        mainHandler.post(() -> startUsbUvcCamera());
                    }
                }
            }, cameraHandler);
        } catch (Exception e) {
            Log.w(TAG, "createCaptureSession error", e);
        }
    }

    public void captureAveragedEmbedding(EmbeddingResultCallback callback) {
        if (!isCameraReady || faceEmbedder == null || faceDetector == null) {
            callback.onError("Camera is not ready yet. Please wait a moment.");
            return;
        }
        if (!isCaptureInProgress.compareAndSet(false, true)) {
            callback.onError("Face verification is already in progress. Please wait.");
            return;
        }
        LivenessScanSession session = new LivenessScanSession();
        activeSession = session;
        captureNextFrame(0, session, callback);
    }

    private void captureNextFrame(int attempt, LivenessScanSession session, EmbeddingResultCallback callback) {
        if (session.completed) {
            return;
        }

        if (!isCameraReady || faceEmbedder == null || faceDetector == null) {
            releaseSessionLock(session);
            callback.onError("Camera stopped before face verification completed.");
            return;
        }

        if (session.sawEyesOpenBeforeBlink && session.sawBlinkClosed && session.sawBlinkReopen && session.collected.size() >= SCAN_FRAME_COUNT) {
            float[] averaged;
            synchronized (session.collected) {
                averaged = FaceEmbedder.averageEmbeddings(session.collected);
            }
            releaseSessionLock(session);
            callback.onSuccess(averaged, activeCameraLabel);
            return;
        }

        if (attempt >= MAX_LIVENESS_ATTEMPTS) {
            if (!session.sawEyesOpenBeforeBlink || !session.sawBlinkClosed || !session.sawBlinkReopen) {
                releaseSessionLock(session);
                callback.onError("Liveness check failed. Please look at the camera with eyes open, then blink once.");
                return;
            }
            float[] averaged;
            synchronized (session.collected) {
                if (session.collected.isEmpty()) {
                    releaseSessionLock(session);
                    callback.onError("No clear face detected. Please look straight at the camera and try again.");
                    return;
                }
                averaged = FaceEmbedder.averageEmbeddings(session.collected);
            }
            releaseSessionLock(session);
            callback.onSuccess(averaged, activeCameraLabel);
            return;
        }

        if (usingUvcMode || singleStreamMode || imageReader == null) {
            mainHandler.post(() -> {
                if (session.completed) {
                    return;
                }
                Bitmap bmp = textureView.getBitmap();
                processCapturedBitmap(bmp, attempt, session, callback);
            });
            return;
        }

        synchronized (frameLock) {
            pendingFrameCallback = bitmap -> processCapturedBitmap(bitmap, attempt, session, callback);
        }
    }

    private void processCapturedBitmap(Bitmap bitmap, int attempt, LivenessScanSession session, EmbeddingResultCallback callback) {
        if (session.completed) {
            recycleBitmapSafely(bitmap);
            return;
        }
        if (bitmap == null || faceDetector == null || faceEmbedder == null) {
            recycleBitmapSafely(bitmap);
            scheduleNextFrame(attempt + 1, session, callback);
            return;
        }

        InputImage inputImage = InputImage.fromBitmap(bitmap, 0);
        faceDetector.process(inputImage)
                .addOnSuccessListener(faces -> {
                    if (session.completed) {
                        recycleBitmapSafely(bitmap);
                        return;
                    }
                    if (faces != null && !faces.isEmpty()) {
                        Face primaryFace = faces.get(0);
                        // Frontal head-pose check
                        float yaw = Math.abs(primaryFace.getHeadEulerAngleY());
                        float pitch = Math.abs(primaryFace.getHeadEulerAngleX());
                        if (yaw > 25f || pitch > 25f) {
                            recycleBitmapSafely(bitmap);
                            scheduleNextFrame(attempt + 1, session, callback);
                            return;
                        }

                        // Active 3-phase blink liveness using ML Kit eye-open probabilities:
                        // 1) Eyes open (> 0.75) -> 2) Eyes closed (< 0.25) -> 3) Eyes reopened (> 0.75)
                        Float leftOpen = primaryFace.getLeftEyeOpenProbability();
                        Float rightOpen = primaryFace.getRightEyeOpenProbability();
                        if (leftOpen == null || rightOpen == null) {
                            recycleBitmapSafely(bitmap);
                            scheduleNextFrame(attempt + 1, session, callback);
                            return;
                        }

                        boolean eyesAreOpen = leftOpen > EYE_OPEN_THRESHOLD && rightOpen > EYE_OPEN_THRESHOLD;
                        boolean eyesAreClosed = leftOpen < EYE_CLOSED_THRESHOLD && rightOpen < EYE_CLOSED_THRESHOLD;

                        if (!session.sawEyesOpenBeforeBlink) {
                            if (eyesAreOpen) {
                                session.sawEyesOpenBeforeBlink = true;
                            }
                            recycleBitmapSafely(bitmap);
                            scheduleNextFrame(attempt + 1, session, callback);
                            return;
                        }

                        if (!session.sawBlinkClosed) {
                            if (eyesAreClosed) {
                                session.sawBlinkClosed = true;
                            }
                            recycleBitmapSafely(bitmap);
                            scheduleNextFrame(attempt + 1, session, callback);
                            return;
                        }

                        if (!eyesAreOpen) {
                            recycleBitmapSafely(bitmap);
                            scheduleNextFrame(attempt + 1, session, callback);
                            return;
                        }

                        session.sawBlinkReopen = true;

                        if (backgroundExecutor.isShutdown() || faceEmbedder == null) {
                            recycleBitmapSafely(bitmap);
                            releaseSessionLock(session);
                            callback.onError("Camera stopped before face verification completed.");
                            return;
                        }

                        backgroundExecutor.execute(() -> {
                            try {
                                FaceEmbedder embedder = faceEmbedder;
                                if (!session.completed && embedder != null && !bitmap.isRecycled()) {
                                    float[] emb = embedder.getAlignedEmbedding(bitmap, primaryFace);
                                    if (emb != null) {
                                        synchronized (session.collected) {
                                            session.collected.add(emb);
                                        }
                                    }
                                }
                            } catch (Exception ex) {
                                Log.w(TAG, "Frame embedding error", ex);
                            } finally {
                                recycleBitmapSafely(bitmap);
                            }
                            scheduleNextFrame(attempt + 1, session, callback);
                        });
                    } else {
                        recycleBitmapSafely(bitmap);
                        scheduleNextFrame(attempt + 1, session, callback);
                    }
                })
                .addOnFailureListener(e -> {
                    recycleBitmapSafely(bitmap);
                    scheduleNextFrame(attempt + 1, session, callback);
                });
    }

    private void scheduleNextFrame(int nextAttempt, LivenessScanSession session, EmbeddingResultCallback callback) {
        if (session.completed) {
            return;
        }
        mainHandler.postDelayed(() -> captureNextFrame(nextAttempt, session, callback), SCAN_FRAME_DELAY_MS);
    }

    private Bitmap yuv420ImageToBitmap(Image image) {
        Bitmap raw = null;
        try {
            Image.Plane[] planes = image.getPlanes();
            ByteBuffer yBuffer = planes[0].getBuffer();
            ByteBuffer uBuffer = planes[1].getBuffer();
            ByteBuffer vBuffer = planes[2].getBuffer();

            int ySize = yBuffer.remaining();
            int uSize = uBuffer.remaining();
            int vSize = vBuffer.remaining();

            byte[] nv21 = new byte[ySize + uSize + vSize];
            yBuffer.get(nv21, 0, ySize);
            vBuffer.get(nv21, ySize, vSize);
            uBuffer.get(nv21, ySize + vSize, uSize);

            YuvImage yuvImage = new YuvImage(nv21, ImageFormat.NV21, image.getWidth(), image.getHeight(), null);
            byte[] jpegBytes;
            try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                yuvImage.compressToJpeg(new Rect(0, 0, image.getWidth(), image.getHeight()), 90, out);
                jpegBytes = out.toByteArray();
            }
            raw = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.length);
            if (raw == null) return null;

            if (sensorOrientation == 0 && currentLensFacing != CameraCharacteristics.LENS_FACING_FRONT) {
                Bitmap result = raw;
                raw = null;
                return result;
            }
            Matrix matrix = new Matrix();
            if (sensorOrientation != 0 && currentLensFacing != CameraCharacteristics.LENS_FACING_EXTERNAL) {
                matrix.postRotate(sensorOrientation);
            }
            if (currentLensFacing == CameraCharacteristics.LENS_FACING_FRONT) {
                matrix.postScale(-1f, 1f);
            }
            Bitmap transformed = Bitmap.createBitmap(raw, 0, 0, raw.getWidth(), raw.getHeight(), matrix, true);
            if (transformed == raw) {
                raw = null;
            }
            return transformed;
        } catch (Exception e) {
            return null;
        } finally {
            recycleBitmapSafely(raw);
        }
    }
}
