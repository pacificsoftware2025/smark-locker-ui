package android_serialport_api;

public class SerialServer {

    // Single process-wide RS485 bus lock so concurrent React Native calls cannot
    // interleave serial commands or overwrite shared reply state.
    public static final Object SERIAL_LOCK = new Object();

    private static volatile SerialControl instance = null;

    public static synchronized SerialControl getInstance() {
        if (instance == null) {
            instance = new SerialControl();
        }
        return instance;
    }

    public SerialServer() {
    }
}
