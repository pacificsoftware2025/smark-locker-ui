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

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;
import com.google.mlkit.vision.face.FaceLandmark;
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
    private static final String FACE_STATUS_EVENT = "FaceScanStatus";
    private static final int REQUEST_CAMERA_PERMISSION = 2001;

    // Speed-tuned liveness and capture constants for top-mounted kiosk USB/Camera2 lenses
    private static final int SCAN_FRAME_COUNT = 2;
    private static final int REQUIRED_OPEN_FRAMES = 2;       // Must confirm stable open eyes across 2 frames before prompting blink
    private static final long MIN_OPEN_BEFORE_BLINK_MS = 180L; // Prevents 1-frame noise from faking an instant blink
    private static final long ACTIVE_FRAME_DELAY_MS = 20L;   // Fast polling once a face is present so blinks aren't missed
    private static final long IDLE_FRAME_DELAY_MS = 75L;     // Light polling while waiting for someone to step in front
    private static final int NO_FACE_RESET_FRAMES = 6;       // ~0.5s without a valid centered face resets blink progress
    private static final int MAX_PREVIEW_CAPTURE_DIM = 480;  // Keeps GPU readback + ML Kit fast while sharp for 112x112 MobileFaceNet

    // Proximity & centering guards relative to the VISIBLE portrait crop (tailored for wide-angle lenses)
    // so off-screen bystanders / reflections / distant posters can NEVER trigger capture, while a
    // customer standing at normal arm's length is still detected immediately.
    private static final float MIN_VISIBLE_FACE_WIDTH_RATIO = 0.24f;
    private static final float MIN_VISIBLE_FACE_HEIGHT_RATIO = 0.15f;

    // Relaxed head pose & eye thresholds tailored for cameras mounted above the portrait screen
    private static final float MAX_YAW_DEG = 28f;
    private static final float MAX_PITCH_DEG = 34f;
    private static final float EYE_OPEN_MIN = 0.58f;
    private static final float EYE_OPEN_AVG = 0.62f;
    private static final float EYE_CLOSED_MAX = 0.32f;
    private static final float EYE_BLINK_DROP = 0.38f;

    private static class FramePayload {
        final Bitmap bitmap;       // Used on USB UVC / singleStreamMode
        final byte[] nv21;         // Used on Camera2 to skip JPEG encoding during detection & blink checks
        final int width;
        final int height;
        final int rotationDeg;

        FramePayload(Bitmap bitmap) {
            this.bitmap = bitmap;
            this.nv21 = null;
            this.width = bitmap != null ? bitmap.getWidth() : 0;
            this.height = bitmap != null ? bitmap.getHeight() : 0;
            this.rotationDeg = 0;
        }

        FramePayload(byte[] nv21, int width, int height, int rotationDeg) {
            this.bitmap = null;
            this.nv21 = nv21;
            this.width = width;
            this.height = height;
            this.rotationDeg = rotationDeg;
        }
    }

    private static class LivenessScanSession {
        final EmbeddingResultCallback callback;
        final List<float[]> collected = new ArrayList<>();
        final AtomicBoolean finished = new AtomicBoolean(false);
        volatile Integer activeTrackingId = null;
        volatile int consecutiveOpenEyeFrames = 0;
        volatile long eyesOpenConfirmedAtMs = 0L;
        volatile boolean sawEyesOpenBeforeBlink = false;
        volatile boolean sawBlinkClosed = false;
        volatile boolean sawBlinkReopen = false;
        volatile float baselineOpenEyeAvg = 0f;
        volatile int consecutiveNoFaceFrames = 0;
        volatile boolean completed = false;

        LivenessScanSession(EmbeddingResultCallback callback) {
            this.callback = callback;
        }

        void resetProgress() {
            activeTrackingId = null;
            consecutiveOpenEyeFrames = 0;
            eyesOpenConfirmedAtMs = 0L;
            sawEyesOpenBeforeBlink = false;
            sawBlinkClosed = false;
            sawBlinkReopen = false;
            baselineOpenEyeAvg = 0f;
            synchronized (collected) {
                collected.clear();
            }
        }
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
    private Surface camera2PreviewSurface = null;
    private ImageReader imageReader;
    private HandlerThread cameraThread;
    private Handler cameraHandler;
    private Size previewSize = new Size(640, 480);
    private int activeVideoWidth = 640;
    private int activeVideoHeight = 480;
    private volatile float previewCropScaleX = 1.0f;
    private volatile float previewCropScaleY = 1.0f;
    private int sensorOrientation = 0;
    private int currentLensFacing = CameraCharacteristics.LENS_FACING_EXTERNAL;
    // Volatile flags are read across UI, Camera2, USB UVC, and background TFLite threads.
    private volatile boolean isDestroyed = false;
    private volatile boolean surfaceReady = false;
    private volatile boolean singleStreamMode = false;

    private volatile ICameraHelper uvcHelper;
    private Surface uvcSurface;
    private volatile boolean usingUvcMode = false;
    private volatile boolean isCameraReady = false;
    private String activeCameraLabel = "Initializing...";
    private volatile String lastEmittedStatus = "";

    private volatile FaceDetector faceDetector;
    private volatile FaceEmbedder faceEmbedder;

    private final Object frameLock = new Object();
    private FramePayloadCallback pendingFrameCallback = null;
    private final AtomicBoolean isCaptureInProgress = new AtomicBoolean(false);
    private volatile LivenessScanSession activeSession = null;

    private interface FramePayloadCallback {
        void onFrame(FramePayload payload);
    }

    private static void recycleBitmapSafely(Bitmap bitmap) {
        if (bitmap != null && !bitmap.isRecycled()) {
            bitmap.recycle();
        }
    }

    private void emitScanStatus(String status, String message) {
        if (status == null || status.equals(lastEmittedStatus)) {
            return;
        }
        lastEmittedStatus = status;
        try {
            if (reactContext != null && reactContext.hasActiveReactInstance()) {
                WritableMap map = Arguments.createMap();
                map.putString("status", status);
                map.putString("message", message != null ? message : "");
                reactContext
                        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                        .emit(FACE_STATUS_EVENT, map);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseSessionLock(LivenessScanSession session) {
        if (session != null) {
            session.completed = true;
        }
        // Only clear pendingFrameCallback and lock flags if this session is still the active one
        // so an old cancelled session cannot wipe a newer session's frame callback.
        if (activeSession == session || session == null) {
            synchronized (frameLock) {
                pendingFrameCallback = null;
            }
            activeSession = null;
            isCaptureInProgress.set(false);
        }
    }

    private void notifySessionSuccess(LivenessScanSession session, float[] embedding, String cameraMode) {
        releaseSessionLock(session);
        if (session != null && session.finished.compareAndSet(false, true) && session.callback != null) {
            emitScanStatus("SUCCESS", "Face captured!");
            session.callback.onSuccess(embedding, cameraMode);
        }
    }

    private void notifySessionError(LivenessScanSession session, String message) {
        releaseSessionLock(session);
        if (session != null && session.finished.compareAndSet(false, true) && session.callback != null) {
            session.callback.onError(message);
        }
    }

    public void cancelCapture() {
        LivenessScanSession existing = activeSession;
        lastEmittedStatus = "";
        if (existing != null) {
            notifySessionError(existing, "SCAN_CANCELLED");
        } else {
            releaseSessionLock(null);
        }
    }

    /**
     * Applies a uniform center-crop Matrix WITH horizontal mirror flip (-scaleX) so a
     * landscape USB/front camera fills the tall portrait kiosk screen edge-to-edge without
     * stretching AND moves naturally like a mirror (move left -> image moves left).
     */
    private void applyCenterCropTransform(int viewW, int viewH) {
        if (viewW <= 0 || viewH <= 0 || activeVideoWidth <= 0 || activeVideoHeight <= 0) {
            return;
        }
        int effectiveW = activeVideoWidth;
        int effectiveH = activeVideoHeight;
        if (!usingUvcMode
                && currentLensFacing != CameraCharacteristics.LENS_FACING_EXTERNAL
                && (sensorOrientation == 90 || sensorOrientation == 270)) {
            effectiveW = activeVideoHeight;
            effectiveH = activeVideoWidth;
        }

        float videoAspect = (float) effectiveW / (float) effectiveH;
        float viewAspect = (float) viewW / (float) viewH;

        float scaleX = 1.0f;
        float scaleY = 1.0f;
        if (videoAspect > viewAspect) {
            scaleX = videoAspect / viewAspect;
        } else if (viewAspect > videoAspect) {
            scaleY = viewAspect / videoAspect;
        }

        previewCropScaleX = scaleX;
        previewCropScaleY = scaleY;

        Matrix matrix = new Matrix();
        // Negative X scale mirrors the external USB/UVC kiosk preview left-to-right around the
        // center pivot so it behaves naturally like a mirror. Note: if a tablet is ever switched to
        // a built-in LENS_FACING_FRONT Camera2 lens, verify mirror orientation on the physical unit.
        matrix.setScale(-scaleX, scaleY, viewW / 2.0f, viewH / 2.0f);
        mainHandler.post(() -> {
            if (!isDestroyed) {
                textureView.setTransform(matrix);
            }
        });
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

        // PERFORMANCE_MODE_FAST gives 2x-3x faster frame processing on kiosk tablets.
        // enableTracking() works with our visible-screen ROI & proximity filter below.
        FaceDetectorOptions options = new FaceDetectorOptions.Builder()
                .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
                .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
                .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
                .setMinFaceSize(0.14f)
                .enableTracking()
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
        applyCenterCropTransform(width, height);

        if (ContextCompat.checkSelfPermission(reactContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Activity activity = reactContext.getCurrentActivity();
            if (activity != null) {
                ActivityCompat.requestPermissions(activity, new String[]{Manifest.permission.CAMERA}, REQUEST_CAMERA_PERMISSION);
            }
            startUsbUvcCamera();
        } else if (cameraIds.length > 0) {
            openCamera2();
        } else {
            startUsbUvcCamera();
        }
    }

    @Override
    public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
        applyCenterCropTransform(width, height);
    }

    @Override
    public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture surface) {
        // Surface can be destroyed temporarily (e.g. sleep/wake) without detaching the view,
        // so stop cameras and pending callbacks here, but keep TFLite/executor teardown in onDetachedFromWindow().
        surfaceReady = false;
        cancelCapture();
        mainHandler.removeCallbacksAndMessages(null);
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
        isDestroyed = true;
        surfaceReady = false;
        cancelCapture();
        mainHandler.removeCallbacksAndMessages(null);
        FaceScanModule.clearActivePreviewView(this);
        releaseAllCameras();
        stopCameraThread();

        // Capture local references and null the fields immediately so no new frame starts inference.
        // Then close ML Kit and the native TFLite Interpreter on backgroundExecutor AFTER any
        // currently running getAlignedEmbedding() finishes (prevents native C++ SIGSEGV crashes).
        final FaceDetector detectorToClose = faceDetector;
        final FaceEmbedder embedderToClose = faceEmbedder;
        faceDetector = null;
        faceEmbedder = null;

        if (!backgroundExecutor.isShutdown()) {
            try {
                backgroundExecutor.execute(() -> {
                    if (detectorToClose != null) {
                        try {
                            detectorToClose.close();
                        } catch (Exception ignored) {
                        }
                    }
                    if (embedderToClose != null) {
                        try {
                            embedderToClose.close();
                        } catch (Exception ignored) {
                        }
                    }
                });
            } catch (Exception ignored) {
            }
            backgroundExecutor.shutdown();
        }
    }

    public void switchCameraMode() {
        if (isDestroyed || !surfaceReady) {
            return;
        }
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
        if (isDestroyed || !surfaceReady) {
            return;
        }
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
                    ICameraHelper helper = uvcHelper;
                    if (!isDestroyed && helper != null) {
                        helper.selectDevice(device);
                    }
                }

                @Override
                public void onDeviceOpen(UsbDevice device, boolean isFirstOpen) {
                    ICameraHelper helper = uvcHelper;
                    if (!isDestroyed && helper != null) {
                        helper.openCamera();
                    }
                }

                @Override
                public void onCameraOpen(UsbDevice device) {
                    ICameraHelper helper = uvcHelper;
                    if (isDestroyed || !surfaceReady || helper == null) {
                        return;
                    }
                    helper.startPreview();
                    SurfaceTexture st = textureView.getSurfaceTexture();
                    if (st != null) {
                        com.serenegiant.usb.Size sz = helper.getPreviewSize();
                        if (sz != null && sz.width > 0 && sz.height > 0) {
                            activeVideoWidth = sz.width;
                            activeVideoHeight = sz.height;
                            st.setDefaultBufferSize(sz.width, sz.height);
                            activeCameraLabel = "USB UVC (" + sz.width + "x" + sz.height + ")";
                        } else {
                            activeVideoWidth = 640;
                            activeVideoHeight = 480;
                            st.setDefaultBufferSize(640, 480);
                            activeCameraLabel = "USB UVC (640x480)";
                        }
                        if (uvcSurface != null) {
                            try {
                                uvcSurface.release();
                            } catch (Exception ignored) {
                            }
                        }
                        uvcSurface = new Surface(st);
                        helper.addSurface(uvcSurface, false);
                        applyCenterCropTransform(textureView.getWidth(), textureView.getHeight());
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
        if (camera2PreviewSurface != null) {
            try {
                camera2PreviewSurface.release();
            } catch (Exception ignored) {
            }
            camera2PreviewSurface = null;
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
        if (isDestroyed || !surfaceReady) {
            return;
        }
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
            activeVideoWidth = previewSize.getWidth();
            activeVideoHeight = previewSize.getHeight();

            if (ContextCompat.checkSelfPermission(reactContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                startUsbUvcCamera();
                return;
            }

            cameraManager.openCamera(camId, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(@NonNull CameraDevice device) {
                    // If the user already closed Face Scan before openCamera completed,
                    // release the hardware camera immediately so it never stays locked (CAMERA_IN_USE).
                    if (isDestroyed || !surfaceReady) {
                        try {
                            device.close();
                        } catch (Exception ignored) {
                        }
                        return;
                    }
                    cameraDevice = device;
                    createCamera2Session(camId, false);
                }

                @Override
                public void onDisconnected(@NonNull CameraDevice device) {
                    device.close();
                    cameraDevice = null;
                    isCameraReady = false;
                    // Reject any waiting JS captureFaceEmbedding() Promise so UI never hangs forever.
                    LivenessScanSession disconnectedSession = activeSession;
                    if (disconnectedSession != null) {
                        notifySessionError(disconnectedSession, "Camera disconnected. Please try again.");
                    }
                }

                @Override
                public void onError(@NonNull CameraDevice device, int error) {
                    device.close();
                    cameraDevice = null;
                    isCameraReady = false;
                    if (!isDestroyed && surfaceReady) {
                        mainHandler.post(() -> {
                            if (!isDestroyed && surfaceReady) {
                                startUsbUvcCamera();
                            }
                        });
                    }
                }
            }, cameraHandler);
        } catch (Exception e) {
            Log.w(TAG, "Camera2 blocked/failed, switching to USB UVC bypass", e);
            if (!isDestroyed && surfaceReady) {
                startUsbUvcCamera();
            }
        }
    }

    private int getCamera2RotationDegrees() {
        if (currentLensFacing == CameraCharacteristics.LENS_FACING_EXTERNAL) {
            return 0;
        }
        int deg = sensorOrientation % 360;
        if (deg < 0) deg += 360;
        return deg;
    }

    private void createCamera2Session(String camId, boolean previewOnlyFallback) {
        if (cameraDevice == null || isDestroyed || !surfaceReady) return;
        SurfaceTexture texture = textureView.getSurfaceTexture();
        if (texture == null) return;

        texture.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
        if (camera2PreviewSurface != null) {
            try {
                camera2PreviewSurface.release();
            } catch (Exception ignored) {
            }
        }
        camera2PreviewSurface = new Surface(texture);
        Surface previewSurface = camera2PreviewSurface;

        List<Surface> targets = new ArrayList<>();
        targets.add(previewSurface);

        if (!previewOnlyFallback) {
            imageReader = ImageReader.newInstance(previewSize.getWidth(), previewSize.getHeight(), ImageFormat.YUV_420_888, 2);
            imageReader.setOnImageAvailableListener(reader -> {
                Image img = null;
                try {
                    img = reader.acquireLatestImage();
                    if (img == null) return;
                    FramePayloadCallback cb;
                    synchronized (frameLock) {
                        cb = pendingFrameCallback;
                        if (cb != null) {
                            pendingFrameCallback = null;
                        }
                    }
                    if (cb != null) {
                        byte[] nv21 = imageToNv21(img);
                        if (nv21 != null) {
                            cb.onFrame(new FramePayload(nv21, img.getWidth(), img.getHeight(), getCamera2RotationDegrees()));
                        } else {
                            cb.onFrame(null);
                        }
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
                    if (cameraDevice == null || isDestroyed || !surfaceReady) return;
                    captureSession = session;
                    try {
                        builder.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
                        session.setRepeatingRequest(builder.build(), null, cameraHandler);
                        isCameraReady = true;
                        activeCameraLabel = "Camera2 ID " + camId + " (" + previewSize.getWidth() + "x" + previewSize.getHeight() + ")";
                        applyCenterCropTransform(textureView.getWidth(), textureView.getHeight());
                    } catch (CameraAccessException e) {
                        Log.w(TAG, "setRepeatingRequest error", e);
                    }
                }

                @Override
                public void onConfigureFailed(@NonNull CameraCaptureSession session) {
                    if (isDestroyed || !surfaceReady) {
                        return;
                    }
                    if (!previewOnlyFallback) {
                        if (imageReader != null) {
                            imageReader.close();
                            imageReader = null;
                        }
                        createCamera2Session(camId, true);
                    } else {
                        mainHandler.post(() -> {
                            if (!isDestroyed && surfaceReady) {
                                startUsbUvcCamera();
                            }
                        });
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
        // If a previous auto-scan session is still lingering, cancel it cleanly before starting fresh.
        if (!isCaptureInProgress.compareAndSet(false, true)) {
            cancelCapture();
            if (!isCaptureInProgress.compareAndSet(false, true)) {
                callback.onError("Face verification is already in progress. Please wait.");
                return;
            }
        }
        lastEmittedStatus = "";
        LivenessScanSession session = new LivenessScanSession(callback);
        activeSession = session;
        emitScanStatus("NO_FACE", "Position your face in the frame");
        captureNextFrame(session);
    }

    private Bitmap captureScaledUvcBitmap() {
        int vidW = activeVideoWidth > 0 ? activeVideoWidth : 640;
        int vidH = activeVideoHeight > 0 ? activeVideoHeight : 480;
        int targetW = vidW;
        int targetH = vidH;
        if (vidW >= vidH && vidW > MAX_PREVIEW_CAPTURE_DIM) {
            targetW = MAX_PREVIEW_CAPTURE_DIM;
            targetH = Math.max(1, Math.round((float) vidH * MAX_PREVIEW_CAPTURE_DIM / vidW));
        } else if (vidH > vidW && vidH > MAX_PREVIEW_CAPTURE_DIM) {
            targetH = MAX_PREVIEW_CAPTURE_DIM;
            targetW = Math.max(1, Math.round((float) vidW * MAX_PREVIEW_CAPTURE_DIM / vidH));
        }
        return textureView.getBitmap(targetW, targetH);
    }

    private void captureNextFrame(LivenessScanSession session) {
        if (session.completed) {
            return;
        }

        if (!isCameraReady || faceEmbedder == null || faceDetector == null) {
            notifySessionError(session, "Camera stopped before face verification completed.");
            return;
        }

        if (session.sawEyesOpenBeforeBlink
                && session.sawBlinkClosed
                && session.sawBlinkReopen
                && session.collected.size() >= SCAN_FRAME_COUNT) {
            float[] averaged;
            synchronized (session.collected) {
                averaged = FaceEmbedder.averageEmbeddings(session.collected);
            }
            if (averaged == null) {
                session.resetProgress();
                scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                return;
            }
            notifySessionSuccess(session, averaged, activeCameraLabel);
            return;
        }

        if (usingUvcMode || singleStreamMode || imageReader == null) {
            mainHandler.post(() -> {
                if (session.completed) {
                    return;
                }
                Bitmap bmp = captureScaledUvcBitmap();
                processCapturedFrame(new FramePayload(bmp), session);
            });
            return;
        }

        synchronized (frameLock) {
            pendingFrameCallback = payload -> processCapturedFrame(payload, session);
        }
    }

    private void processCapturedFrame(FramePayload payload, LivenessScanSession session) {
        if (session.completed || isDestroyed) {
            if (payload != null) recycleBitmapSafely(payload.bitmap);
            return;
        }
        FaceDetector detector = faceDetector;
        if (payload == null || detector == null || faceEmbedder == null) {
            scheduleNextFrame(session, IDLE_FRAME_DELAY_MS);
            return;
        }

        InputImage inputImage;
        if (payload.nv21 != null) {
            inputImage = InputImage.fromByteArray(
                    payload.nv21,
                    payload.width,
                    payload.height,
                    payload.rotationDeg,
                    InputImage.IMAGE_FORMAT_NV21
            );
        } else if (payload.bitmap != null) {
            inputImage = InputImage.fromBitmap(payload.bitmap, 0);
        } else {
            scheduleNextFrame(session, IDLE_FRAME_DELAY_MS);
            return;
        }

        detector.process(inputImage)
                .addOnSuccessListener(faces -> {
                    if (session.completed) {
                        recycleBitmapSafely(payload.bitmap);
                        return;
                    }

                    if (faces == null || faces.isEmpty()) {
                        recycleBitmapSafely(payload.bitmap);
                        session.consecutiveNoFaceFrames += 1;
                        if (session.consecutiveNoFaceFrames >= NO_FACE_RESET_FRAMES) {
                            session.resetProgress();
                            emitScanStatus("NO_FACE", "Position your face in the frame");
                        }
                        scheduleNextFrame(session, IDLE_FRAME_DELAY_MS);
                        return;
                    }

                    // Determine upright frame dimensions matching ML Kit's boundingBox coordinate space
                    int uprightW = (payload.rotationDeg == 90 || payload.rotationDeg == 270) ? payload.height : payload.width;
                    int uprightH = (payload.rotationDeg == 90 || payload.rotationDeg == 270) ? payload.width : payload.height;

                    // Compute the visible center-cropped region shown on the portrait kiosk screen.
                    // Any face outside this visible region is off-screen (cropped out of TextureView)
                    // and MUST be ignored so side bystanders can never trigger a ghost capture.
                    float safeScaleX = Math.max(1.0f, previewCropScaleX);
                    float safeScaleY = Math.max(1.0f, previewCropScaleY);
                    float visibleHalfW = (uprightW / safeScaleX) * 0.5f;
                    float visibleHalfH = (uprightH / safeScaleY) * 0.5f;
                    float visibleMinX = (uprightW * 0.5f) - (visibleHalfW * 0.85f);
                    float visibleMaxX = (uprightW * 0.5f) + (visibleHalfW * 0.85f);
                    float visibleMinY = (uprightH * 0.5f) - (visibleHalfH * 0.88f);
                    float visibleMaxY = (uprightH * 0.5f) + (visibleHalfH * 0.88f);

                    // Pick the largest face strictly inside the visible portrait screen area
                    Face primaryFace = null;
                    int bestArea = -1;
                    for (int i = 0; i < faces.size(); i++) {
                        Face candidate = faces.get(i);
                        Rect box = candidate.getBoundingBox();
                        float cx = box.exactCenterX();
                        float cy = box.exactCenterY();
                        boolean insideVisibleScreen = cx >= visibleMinX && cx <= visibleMaxX
                                && cy >= visibleMinY && cy <= visibleMaxY;
                        if (!insideVisibleScreen) {
                            continue;
                        }
                        int area = box.width() * box.height();
                        if (area > bestArea) {
                            bestArea = area;
                            primaryFace = candidate;
                        }
                    }

                    if (primaryFace == null) {
                        recycleBitmapSafely(payload.bitmap);
                        session.consecutiveNoFaceFrames += 1;
                        if (session.consecutiveNoFaceFrames >= NO_FACE_RESET_FRAMES) {
                            session.resetProgress();
                            emitScanStatus("NO_FACE", "Position your face in the frame");
                        }
                        scheduleNextFrame(session, IDLE_FRAME_DELAY_MS);
                        return;
                    }

                    // Require the face to be close enough relative to the visible portrait crop
                    // (rejects distant passersby/posters while keeping arm's-length scanning effortless)
                    Rect primaryBox = primaryFace.getBoundingBox();
                    float visibleW = uprightW / safeScaleX;
                    float visibleH = uprightH / safeScaleY;
                    if (visibleW > 0f && visibleH > 0f) {
                        float widthRatio = (float) primaryBox.width() / visibleW;
                        float heightRatio = (float) primaryBox.height() / visibleH;
                        if (widthRatio < MIN_VISIBLE_FACE_WIDTH_RATIO || heightRatio < MIN_VISIBLE_FACE_HEIGHT_RATIO) {
                            recycleBitmapSafely(payload.bitmap);
                            session.consecutiveNoFaceFrames += 1;
                            if (session.consecutiveNoFaceFrames >= NO_FACE_RESET_FRAMES) {
                                session.resetProgress();
                            }
                            emitScanStatus("ALIGN_FACE", "Step closer to the camera");
                            scheduleNextFrame(session, IDLE_FRAME_DELAY_MS);
                            return;
                        }
                    }

                    // Confirm real facial landmarks (both eyes + nose) so shadows/patterns can never pass
                    FaceLandmark leftEyeLm = primaryFace.getLandmark(FaceLandmark.LEFT_EYE);
                    FaceLandmark rightEyeLm = primaryFace.getLandmark(FaceLandmark.RIGHT_EYE);
                    FaceLandmark noseLm = primaryFace.getLandmark(FaceLandmark.NOSE_BASE);
                    if (leftEyeLm == null || rightEyeLm == null || noseLm == null) {
                        recycleBitmapSafely(payload.bitmap);
                        session.consecutiveNoFaceFrames += 1;
                        if (session.consecutiveNoFaceFrames >= NO_FACE_RESET_FRAMES) {
                            session.resetProgress();
                            emitScanStatus("NO_FACE", "Position your face in the frame");
                        }
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                        return;
                    }

                    session.consecutiveNoFaceFrames = 0;

                    // If a different person steps into frame (trackingId changes), restart liveness cleanly
                    Integer tid = primaryFace.getTrackingId();
                    if (tid != null) {
                        if (session.activeTrackingId != null && !session.activeTrackingId.equals(tid)) {
                            session.resetProgress();
                        }
                        session.activeTrackingId = tid;
                    }

                    // Frontal head-pose check (relaxed pitch for top-mounted locker cameras)
                    float yaw = Math.abs(primaryFace.getHeadEulerAngleY());
                    float pitch = Math.abs(primaryFace.getHeadEulerAngleX());
                    if (yaw > MAX_YAW_DEG || pitch > MAX_PITCH_DEG) {
                        recycleBitmapSafely(payload.bitmap);
                        emitScanStatus("ALIGN_FACE", "Look up at the camera");
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                        return;
                    }

                    // Active 3-phase blink liveness using ML Kit eye-open probabilities:
                    // 1) Stable open eyes (2 frames) -> 2) Eyes closed (after >= 180ms) -> 3) Eyes reopened
                    Float leftOpen = primaryFace.getLeftEyeOpenProbability();
                    Float rightOpen = primaryFace.getRightEyeOpenProbability();
                    if (leftOpen == null || rightOpen == null) {
                        recycleBitmapSafely(payload.bitmap);
                        emitScanStatus("ALIGN_FACE", "Look up at the camera");
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                        return;
                    }

                    float avgOpen = (leftOpen + rightOpen) * 0.5f;
                    boolean eyesAreOpen = (leftOpen >= EYE_OPEN_MIN && rightOpen >= EYE_OPEN_MIN)
                            || (avgOpen >= EYE_OPEN_AVG && leftOpen >= 0.48f && rightOpen >= 0.48f);
                    boolean absoluteClosed = (leftOpen <= EYE_CLOSED_MAX && rightOpen <= EYE_CLOSED_MAX)
                            || avgOpen <= 0.28f;
                    boolean relativeBlinkDrop = session.baselineOpenEyeAvg >= 0.65f
                            && (session.baselineOpenEyeAvg - avgOpen) >= EYE_BLINK_DROP
                            && avgOpen <= 0.42f;
                    boolean eyesAreClosed = absoluteClosed || relativeBlinkDrop;

                    if (!session.sawEyesOpenBeforeBlink) {
                        if (eyesAreOpen) {
                            session.consecutiveOpenEyeFrames += 1;
                            if (avgOpen > session.baselineOpenEyeAvg) {
                                session.baselineOpenEyeAvg = avgOpen;
                            }
                            if (session.consecutiveOpenEyeFrames >= REQUIRED_OPEN_FRAMES) {
                                session.sawEyesOpenBeforeBlink = true;
                                session.eyesOpenConfirmedAtMs = System.currentTimeMillis();
                                emitScanStatus("PLEASE_BLINK", "Please blink once");
                            } else {
                                emitScanStatus("OPEN_EYES", "Hold still — face detected");
                            }
                        } else {
                            session.consecutiveOpenEyeFrames = 0;
                            emitScanStatus("OPEN_EYES", "Look at the camera with eyes open");
                        }
                        recycleBitmapSafely(payload.bitmap);
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                        return;
                    }

                    if (!session.sawBlinkClosed) {
                        long elapsedSinceOpenMs = System.currentTimeMillis() - session.eyesOpenConfirmedAtMs;
                        if (eyesAreClosed && elapsedSinceOpenMs >= MIN_OPEN_BEFORE_BLINK_MS) {
                            session.sawBlinkClosed = true;
                            emitScanStatus("BLINK_DETECTED", "Hold still — capturing...");
                        } else {
                            if (eyesAreOpen && avgOpen > session.baselineOpenEyeAvg) {
                                session.baselineOpenEyeAvg = avgOpen;
                            }
                            emitScanStatus("PLEASE_BLINK", "Please blink once");
                        }
                        recycleBitmapSafely(payload.bitmap);
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                        return;
                    }

                    if (!eyesAreOpen) {
                        recycleBitmapSafely(payload.bitmap);
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                        return;
                    }

                    session.sawBlinkReopen = true;
                    emitScanStatus("CAPTURING", "Hold still — capturing...");

                    if (backgroundExecutor.isShutdown() || faceEmbedder == null) {
                        recycleBitmapSafely(payload.bitmap);
                        notifySessionError(session, "Camera stopped before face verification completed.");
                        return;
                    }

                    final Face matchedFace = primaryFace;
                    backgroundExecutor.execute(() -> {
                        Bitmap workingBmp = payload.bitmap;
                        try {
                            FaceEmbedder embedder = faceEmbedder;
                            if (!session.completed && embedder != null) {
                                if (workingBmp == null && payload.nv21 != null) {
                                    workingBmp = nv21ToBitmap(payload.nv21, payload.width, payload.height, payload.rotationDeg);
                                }
                                if (workingBmp != null && !workingBmp.isRecycled()) {
                                    float[] emb = embedder.getAlignedEmbedding(workingBmp, matchedFace);
                                    if (emb != null) {
                                        synchronized (session.collected) {
                                            session.collected.add(emb);
                                        }
                                    }
                                }
                            }
                        } catch (Exception ex) {
                            Log.w(TAG, "Frame embedding error", ex);
                        } finally {
                            recycleBitmapSafely(workingBmp);
                        }
                        scheduleNextFrame(session, ACTIVE_FRAME_DELAY_MS);
                    });
                })
                .addOnFailureListener(e -> {
                    recycleBitmapSafely(payload.bitmap);
                    scheduleNextFrame(session, IDLE_FRAME_DELAY_MS);
                });
    }

    private void scheduleNextFrame(LivenessScanSession session, long delayMs) {
        if (session.completed || isDestroyed) {
            return;
        }
        mainHandler.postDelayed(() -> captureNextFrame(session), delayMs);
    }

    /**
     * Converts Camera2 YUV_420_888 planes into a tightly packed NV21 byte array, handling
     * both planar and semi-planar row/pixel strides safely across Android camera drivers.
     */
    private byte[] imageToNv21(Image image) {
        try {
            int width = image.getWidth();
            int height = image.getHeight();
            int ySize = width * height;
            int uvSize = width * height / 2;
            byte[] nv21 = new byte[ySize + uvSize];

            Image.Plane yPlane = image.getPlanes()[0];
            Image.Plane uPlane = image.getPlanes()[1];
            Image.Plane vPlane = image.getPlanes()[2];

            ByteBuffer yBuffer = yPlane.getBuffer();
            ByteBuffer uBuffer = uPlane.getBuffer();
            ByteBuffer vBuffer = vPlane.getBuffer();

            int yRowStride = yPlane.getRowStride();
            int yPixelStride = yPlane.getPixelStride();
            int pos = 0;

            if (yRowStride == width && yPixelStride == 1) {
                yBuffer.get(nv21, 0, ySize);
                pos = ySize;
            } else {
                for (int row = 0; row < height; row++) {
                    int rowStart = row * yRowStride;
                    for (int col = 0; col < width; col++) {
                        nv21[pos++] = yBuffer.get(rowStart + col * yPixelStride);
                    }
                }
            }

            int uvHeight = height / 2;
            int uvWidth = width / 2;
            int uRowStride = uPlane.getRowStride();
            int uPixelStride = uPlane.getPixelStride();
            int vRowStride = vPlane.getRowStride();
            int vPixelStride = vPlane.getPixelStride();

            for (int row = 0; row < uvHeight; row++) {
                int uRowStart = row * uRowStride;
                int vRowStart = row * vRowStride;
                for (int col = 0; col < uvWidth; col++) {
                    nv21[pos++] = vBuffer.get(vRowStart + col * vPixelStride);
                    nv21[pos++] = uBuffer.get(uRowStart + col * uPixelStride);
                }
            }

            return nv21;
        } catch (Exception e) {
            Log.w(TAG, "imageToNv21 failed", e);
            return null;
        }
    }

    /**
     * Only invoked on the 2 final post-blink frames when extracting MobileFaceNet embeddings.
     */
    private Bitmap nv21ToBitmap(byte[] nv21, int width, int height, int rotationDeg) {
        Bitmap raw = null;
        try {
            YuvImage yuvImage = new YuvImage(nv21, ImageFormat.NV21, width, height, null);
            byte[] jpegBytes;
            try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                yuvImage.compressToJpeg(new Rect(0, 0, width, height), 90, out);
                jpegBytes = out.toByteArray();
            }
            raw = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.length);
            if (raw == null) return null;

            if (rotationDeg == 0) {
                Bitmap result = raw;
                raw = null;
                return result;
            }
            Matrix matrix = new Matrix();
            matrix.postRotate(rotationDeg);
            Bitmap transformed = Bitmap.createBitmap(raw, 0, 0, raw.getWidth(), raw.getHeight(), matrix, true);
            if (transformed == raw) {
                raw = null;
            }
            return transformed;
        } catch (Exception e) {
            Log.w(TAG, "nv21ToBitmap failed", e);
            return null;
        } finally {
            recycleBitmapSafely(raw);
        }
    }
}
