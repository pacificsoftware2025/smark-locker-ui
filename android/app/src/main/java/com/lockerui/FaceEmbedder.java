package com.lockerui;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.graphics.Bitmap;
import android.graphics.Matrix;
import android.graphics.PointF;
import android.graphics.Rect;

import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceLandmark;

import org.tensorflow.lite.Interpreter;

import java.io.FileInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.MappedByteBuffer;
import java.nio.channels.FileChannel;
import java.util.List;

public class FaceEmbedder {
    private static final String MODEL_FILE = "mobilefacenet.tflite";
    private final Interpreter interpreter;
    private final int inputWidth;
    private final int inputHeight;
    private final int embeddingSize;

    public FaceEmbedder(Context context) throws IOException {
        MappedByteBuffer modelBuffer = loadModelFile(context);
        Interpreter.Options options = new Interpreter.Options();
        options.setNumThreads(4);
        this.interpreter = new Interpreter(modelBuffer, options);

        int[] inputShape = interpreter.getInputTensor(0).shape();
        this.inputHeight = inputShape[1];
        this.inputWidth = inputShape[2];

        int[] outputShape = interpreter.getOutputTensor(0).shape();
        this.embeddingSize = outputShape[1];
    }

    private MappedByteBuffer loadModelFile(Context context) throws IOException {
        try (AssetFileDescriptor fileDescriptor = context.getAssets().openFd(MODEL_FILE);
             FileInputStream inputStream = new FileInputStream(fileDescriptor.getFileDescriptor());
             FileChannel fileChannel = inputStream.getChannel()) {
            long startOffset = fileDescriptor.getStartOffset();
            long declaredLength = fileDescriptor.getDeclaredLength();
            return fileChannel.map(FileChannel.MapMode.READ_ONLY, startOffset, declaredLength);
        }
    }

    /**
     * Extracts an L2-normalized embedding using eye-landmark alignment and a square crop
     * so head tilt and aspect-ratio distortion do not degrade matching accuracy.
     */
    public float[] getAlignedEmbedding(Bitmap sourceBitmap, Face face) {
        Bitmap workingBitmap = sourceBitmap;
        Bitmap rotatedBitmap = null;
        Bitmap cropped = null;
        Bitmap resized = null;

        try {
            Rect bounds = face.getBoundingBox();

            FaceLandmark leftEye = face.getLandmark(FaceLandmark.LEFT_EYE);
            FaceLandmark rightEye = face.getLandmark(FaceLandmark.RIGHT_EYE);

            if (leftEye != null && rightEye != null) {
                PointF le = leftEye.getPosition();
                PointF re = rightEye.getPosition();

                // In image coordinates, ensure we compute angle from left-most eye to right-most eye
                float dx = re.x - le.x;
                float dy = re.y - le.y;
                if (dx < 0) {
                    dx = -dx;
                    dy = -dy;
                }
                float angleDeg = (float) Math.toDegrees(Math.atan2(dy, dx));

                if (Math.abs(angleDeg) > 1.5f) {
                    float cx = bounds.exactCenterX();
                    float cy = bounds.exactCenterY();
                    Matrix rot = new Matrix();
                    rot.postRotate(-angleDeg, cx, cy);
                    rotatedBitmap = Bitmap.createBitmap(
                            sourceBitmap, 0, 0, sourceBitmap.getWidth(), sourceBitmap.getHeight(), rot, true
                    );
                    workingBitmap = rotatedBitmap;
                }
            }

            // Square crop centered on face with 15% margin to preserve facial proportions
            int side = Math.round(Math.max(bounds.width(), bounds.height()) * 1.15f);
            side = Math.max(1, side);

            int centerX = Math.round(bounds.exactCenterX());
            int centerY = Math.round(bounds.exactCenterY());

            int left = Math.max(0, centerX - side / 2);
            int top = Math.max(0, centerY - side / 2);
            int right = Math.min(workingBitmap.getWidth(), left + side);
            int bottom = Math.min(workingBitmap.getHeight(), top + side);

            // Adjust origin if clamped on right/bottom edge
            int cropW = Math.max(1, right - left);
            int cropH = Math.max(1, bottom - top);
            int squareSize = Math.max(1, Math.min(cropW, cropH));

            cropped = Bitmap.createBitmap(workingBitmap, left, top, squareSize, squareSize);
            resized = Bitmap.createScaledBitmap(cropped, inputWidth, inputHeight, true);

            ByteBuffer inputBuffer = ByteBuffer.allocateDirect(4 * inputWidth * inputHeight * 3);
            inputBuffer.order(ByteOrder.nativeOrder());

            int[] intValues = new int[inputWidth * inputHeight];
            resized.getPixels(intValues, 0, inputWidth, 0, 0, inputWidth, inputHeight);

            for (int pixel : intValues) {
                float r = (((pixel >> 16) & 0xFF) - 127.5f) / 128.0f;
                float g = (((pixel >> 8) & 0xFF) - 127.5f) / 128.0f;
                float b = ((pixel & 0xFF) - 127.5f) / 128.0f;
                inputBuffer.putFloat(r);
                inputBuffer.putFloat(g);
                inputBuffer.putFloat(b);
            }

            float[][] output = new float[1][embeddingSize];
            interpreter.run(inputBuffer, output);

            return l2Normalize(output[0]);
        } finally {
            if (resized != null && resized != cropped && !resized.isRecycled()) {
                resized.recycle();
            }
            if (cropped != null && cropped != workingBitmap && !cropped.isRecycled()) {
                cropped.recycle();
            }
            if (rotatedBitmap != null && rotatedBitmap != sourceBitmap && !rotatedBitmap.isRecycled()) {
                rotatedBitmap.recycle();
            }
        }
    }

    public static float[] averageEmbeddings(List<float[]> vectors) {
        if (vectors == null || vectors.isEmpty()) {
            return null;
        }
        int len = vectors.get(0).length;
        float[] avg = new float[len];
        for (float[] vec : vectors) {
            if (vec.length != len) continue;
            for (int i = 0; i < len; i++) {
                avg[i] += vec[i];
            }
        }
        for (int i = 0; i < len; i++) {
            avg[i] /= vectors.size();
        }
        return l2Normalize(avg);
    }

    private static float[] l2Normalize(float[] vec) {
        double normSq = 0.0;
        for (float v : vec) {
            normSq += v * v;
        }
        float norm = (float) Math.sqrt(normSq);
        if (norm > 0f) {
            for (int i = 0; i < vec.length; i++) {
                vec[i] = vec[i] / norm;
            }
        }
        return vec;
    }

    public void close() {
        if (interpreter != null) {
            interpreter.close();
        }
    }
}
