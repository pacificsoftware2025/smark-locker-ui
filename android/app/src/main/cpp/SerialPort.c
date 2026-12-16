/*
 * Copyright 2009-2011 Cedric Priscal
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#include <termios.h>
#include <unistd.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <string.h>
#include <jni.h>

#include "SerialPort.h"

#include "android/log.h"
static const char *TAG="serial_port";
#define LOGI(fmt, args...) __android_log_print(ANDROID_LOG_INFO,  TAG, fmt, ##args)
#define LOGD(fmt, args...) __android_log_print(ANDROID_LOG_DEBUG, TAG, fmt, ##args)
#define LOGE(fmt, args...) __android_log_print(ANDROID_LOG_ERROR, TAG, fmt, ##args)

/* Strict allowlist matching ^/dev/tty(S|USB)[0-4]$ */
static int is_valid_serial_path(const char *path)
{
	if (path == NULL) {
		return 0;
	}
	size_t len = strlen(path);
	if (len == 10 && strncmp(path, "/dev/ttyS", 9) == 0) {
		return (path[9] >= '0' && path[9] <= '4');
	}
	if (len == 12 && strncmp(path, "/dev/ttyUSB", 11) == 0) {
		return (path[11] >= '0' && path[11] <= '4');
	}
	return 0;
}

static speed_t getBaudrate(jint baudrate)
{
	switch(baudrate) {
	case 0: return B0;
	case 50: return B50;
	case 75: return B75;
	case 110: return B110;
	case 134: return B134;
	case 150: return B150;
	case 200: return B200;
	case 300: return B300;
	case 600: return B600;
	case 1200: return B1200;
	case 1800: return B1800;
	case 2400: return B2400;
	case 4800: return B4800;
	case 9600: return B9600;
	case 19200: return B19200;
	case 38400: return B38400;
	case 57600: return B57600;
	case 115200: return B115200;
	case 230400: return B230400;
	case 460800: return B460800;
	case 500000: return B500000;
	case 576000: return B576000;
	case 921600: return B921600;
	case 1000000: return B1000000;
	case 1152000: return B1152000;
	case 1500000: return B1500000;
	case 2000000: return B2000000;
	case 2500000: return B2500000;
	case 3000000: return B3000000;
	case 3500000: return B3500000;
	case 4000000: return B4000000;
	default: return -1;
	}
}

/*
 * Class:     android_serialport_SerialPort
 * Method:    open
 * Signature: (Ljava/lang/String;II)Ljava/io/FileDescriptor;
 */
JNIEXPORT jobject JNICALL Java_android_1serialport_1api_SerialPort_open
  (JNIEnv *env, jclass thiz, jstring path, jint baudrate, jint flags)
{
	int fd = -1;
	speed_t speed;
	jobject mFileDescriptor = NULL;

	if (env == NULL || path == NULL) {
		LOGE("Invalid JNI arguments in SerialPort.open");
		return NULL;
	}

	/* Check arguments */
	{
		speed = getBaudrate(baudrate);
		if (speed == (speed_t)-1) {
			LOGE("Invalid baudrate");
			return NULL;
		}
	}

	/* Opening device */
	{
		jboolean iscopy = JNI_FALSE;
		const char *path_utf = (*env)->GetStringUTFChars(env, path, &iscopy);
		if (path_utf == NULL) {
			LOGE("GetStringUTFChars returned NULL");
			return NULL;
		}

		if (!is_valid_serial_path(path_utf)) {
			LOGE("Rejected invalid serial device path: %s", path_utf);
			(*env)->ReleaseStringUTFChars(env, path, path_utf);
			return NULL;
		}

		LOGD("Opening serial port %s with flags 0x%x", path_utf, O_RDWR | flags);
		fd = open(path_utf, O_RDWR | flags);
		LOGD("open() fd = %d", fd);
		(*env)->ReleaseStringUTFChars(env, path, path_utf);
		if (fd == -1) {
			LOGE("Cannot open port");
			return NULL;
		}
	}

	/* Configure device */
	{
		struct termios cfg;
		LOGD("Configuring serial port");
		if (tcgetattr(fd, &cfg)) {
			LOGE("tcgetattr() failed");
			close(fd);
			return NULL;
		}

		cfmakeraw(&cfg);
		cfsetispeed(&cfg, speed);
		cfsetospeed(&cfg, speed);

		if (tcsetattr(fd, TCSANOW, &cfg)) {
			LOGE("tcsetattr() failed");
			close(fd);
			return NULL;
		}
	}

	/* Create a corresponding file descriptor */
	{
		jclass cFileDescriptor = (*env)->FindClass(env, "java/io/FileDescriptor");
		if (cFileDescriptor == NULL) {
			LOGE("FindClass(java/io/FileDescriptor) returned NULL");
			close(fd);
			return NULL;
		}
		jmethodID iFileDescriptor = (*env)->GetMethodID(env, cFileDescriptor, "<init>", "()V");
		if (iFileDescriptor == NULL) {
			LOGE("GetMethodID(FileDescriptor.<init>) returned NULL");
			close(fd);
			return NULL;
		}
		jfieldID descriptorID = (*env)->GetFieldID(env, cFileDescriptor, "descriptor", "I");
		if (descriptorID == NULL) {
			LOGE("GetFieldID(FileDescriptor.descriptor) returned NULL");
			close(fd);
			return NULL;
		}
		mFileDescriptor = (*env)->NewObject(env, cFileDescriptor, iFileDescriptor);
		if (mFileDescriptor == NULL) {
			LOGE("NewObject(FileDescriptor) returned NULL");
			close(fd);
			return NULL;
		}
		(*env)->SetIntField(env, mFileDescriptor, descriptorID, (jint)fd);
	}

	return mFileDescriptor;
}

/*
 * Class:     cedric_serial_SerialPort
 * Method:    close
 * Signature: ()V
 */
JNIEXPORT void JNICALL Java_android_1serialport_1api_SerialPort_close
  (JNIEnv *env, jobject thiz)
{
	if (env == NULL || thiz == NULL) {
		return;
	}

	jclass SerialPortClass = (*env)->GetObjectClass(env, thiz);
	if (SerialPortClass == NULL) {
		return;
	}
	jclass FileDescriptorClass = (*env)->FindClass(env, "java/io/FileDescriptor");
	if (FileDescriptorClass == NULL) {
		return;
	}

	jfieldID mFdID = (*env)->GetFieldID(env, SerialPortClass, "mFd", "Ljava/io/FileDescriptor;");
	if (mFdID == NULL) {
		return;
	}
	jfieldID descriptorID = (*env)->GetFieldID(env, FileDescriptorClass, "descriptor", "I");
	if (descriptorID == NULL) {
		return;
	}

	jobject mFd = (*env)->GetObjectField(env, thiz, mFdID);
	if (mFd == NULL) {
		return;
	}

	jint descriptor = (*env)->GetIntField(env, mFd, descriptorID);
	if (descriptor >= 0) {
		LOGD("close(fd = %d)", descriptor);
		close(descriptor);
		(*env)->SetIntField(env, mFd, descriptorID, (jint)-1);
	}
}
