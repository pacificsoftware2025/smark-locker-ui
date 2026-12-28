package android_serialport_api;

import android.util.Log;

import java.nio.file.OpenOption;
import java.security.KeyStore;
import java.util.HashMap;

public class SerialControl extends SerialHelper {

    //锁板类型
    public enum LockBoardType
    {
        ATAT,  //锁板类型 不带红外
        ATZL,  //锁板类型 带红外
        ATJM  //锁板类型  不带红外
    }

    //电子锁状态
    public enum LockStatus
    {
        Close,  //默认是关闭，
        Open   //打开
    }

    //箱子是否为空
    public enum IsEmpty
    {
        Empty,   //默认是空，
        NoEmpty   //不为空
    }


    //错误类型
    public enum ErrorType
    {
        No_Error,                     // No Error
        Unknown_Error,              // Unknown Error
        No_Init,                    // No Init
        Invalid_Parameter,          // Invalid Parameter
        Invalid_COM_PORT,           // Invalid COM PORT
        Exception_Error,            // Exception Error
        Communication_Error,        // Communication Error
        Communication_Timeout,      // Communication Timeout
        Invalid_Lock_Board_Type     // Invalid Lock Board Type
     }

    //返回值
    public class ResultMsg{

        public ResultMsg(ErrorType errType)
        {
            this.errType = errType;
            this.errMsg = "";
            this.value = null;
        }
        public ResultMsg(ErrorType errType,String errMsg)
        {
            this.errType = errType;
            this.errMsg = ((errMsg==null)? "" : errMsg);
            this.value = null;
        }
        public ResultMsg(ErrorType errType,String errMsg,Object object)
        {
            this.errType = errType;
            this.errMsg = ((errMsg==null)? "" : errMsg);
            this.value = object;
        }

        private ErrorType errType;
        private String    errMsg = "";
        private Object    value = null;

        public ErrorType getErrType() {
            return errType;
        }

        public void setErrType(ErrorType errType) {
            this.errType = errType;
        }

        public String getErrMsg() {
            return errMsg;
        }

        public void setErrMsg(String errMsg) {
            this.errMsg = errMsg;
        }

        public Object getValue() {
            return value;
        }
        public void setValue(Object value) {
            this.value = value;
        }

        /**
         * 获取最后错误信息
         * @return 错误信息
         */
        public String getErrMsgById(ErrorType errorId)
        {
            switch (errorId)
            {
                case No_Error:
                    return "No Error";
                case Unknown_Error:
                    return "Unknown Error";
                case No_Init:
                    return "No Init";
                case Invalid_Parameter:
                    return "Invalid Parameter";
                case Exception_Error:
                    return "Exception Error";
                case Invalid_COM_PORT:
                    return "Invalid COM PORT";
                case Communication_Error:
                    return "Communication Error";
                case Communication_Timeout:
                    return "Communication Timeout";
                case Invalid_Lock_Board_Type:
                    return "Invalid Lock Board Type";
                default:
                    return "Unknown Error";
            }
        }
    }

    public SerialControl( ){

    }

    public static final int MAX_BOX_NUM = 15; //最大支持15块锁板  1 - 15
    public static final int MAX_DOOR_NUM = 50; //最大支持20门     1 - 20

    private static final long DeFaultDelayTime = 3000; //默认延迟时间


    private volatile boolean lastRevMSGIsOk = false; //是否有数据到达
    private volatile String lastRevMSG = "";         //最后一次接收串口数据

    private boolean initDll = false;     //是否初始化

    private LockBoardType lockBoardType = LockBoardType.ATAT; //锁板类型


    /**
     * 消息检查
     * @param delayTime 延时等待
     * @return 是否成功
     */
    private boolean GetReceivedMsg(long delayTime)
    {
        long nNum = delayTime / 10;

        while (nNum >= 0)
        {
            if (lastRevMSGIsOk)
            {
                return true;
            }

            nNum--;

            try {
                Thread.sleep(10);
            }catch (Exception e){

            }
        }

        return false;
    }

    public ResultMsg Init(String port, LockBoardType type)
    {
        synchronized (SerialServer.SERIAL_LOCK) {
            //如果初始化，不再初始化
            if (initDll)
            {
                return new ResultMsg(ErrorType.No_Init);
            }

            lockBoardType = type;

            if (port == null || port.length() == 0)
            {
                return new ResultMsg(ErrorType.Invalid_COM_PORT);
            }

            this.setPort(port);

            //---- 打开串口
            try{
                this.open();
            }catch (Exception e){
                return new ResultMsg(ErrorType.Invalid_COM_PORT,e.getMessage());
            }

            initDll = true;
            return new ResultMsg(ErrorType.No_Error);
        }
    }

    @Override
    public void close() {
        synchronized (SerialServer.SERIAL_LOCK) {
            initDll = false;
            lastRevMSGIsOk = false;
            lastRevMSG = "";
            super.close();
        }
    }

    /**
     * 查询锁板是否存在
     * @param box
     * @param delayTime
     * @return
     */
    public ResultMsg hasBoard(int box, long delayTime)
    {
        synchronized (SerialServer.SERIAL_LOCK) {
            lastRevMSG = "";
            lastRevMSGIsOk = false;

            if (!initDll)
            {
                return new ResultMsg(ErrorType.No_Init);
            }

            if (lockBoardType == LockBoardType.ATZL)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATJM)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATAT)
            {
                return hasBoardAT(box, delayTime);
            }
            else
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
        }
    }
    private ResultMsg hasBoardAT(int box, long delayTime)
    {

        if (box < 1 || box > MAX_BOX_NUM)
        {
            return new ResultMsg(ErrorType.Invalid_Parameter);
        }


        StringBuilder sb = new StringBuilder();

        int nByte1 = 0x5A; //固定
        int nByte2 = 0x5A; //固定
        int nByte3 = 0x00; //固定  源地址
        int nByte4 = box;  //      目的地址
        int nByte5 = 0x00;  //固定 序号
        int nByte6 = 0x02;  //     命令 查询
        int nByte7 = 0x00;  //固定 结果
        int nByte8 = 0x00;  //     数据长度
        int nByteXor = nByte3 ^ nByte4 ^ nByte5 ^ nByte6 ^ nByte7 ^ nByte8;  //     数据

        sb.append(String.format("%02X", nByte1));
        sb.append(String.format("%02X", nByte2));
        sb.append(String.format("%02X", nByte3));
        sb.append(String.format("%02X", nByte4));
        sb.append(String.format("%02X", nByte5));
        sb.append(String.format("%02X", nByte6));
        sb.append(String.format("%02X", nByte7));
        sb.append(String.format("%02X", nByte8));
        sb.append(String.format("%02X", nByteXor));

        String strCMD = sb.toString();
        try
        {
            sendHex(strCMD);
        }
        catch (Exception ex)
        {
            return new ResultMsg(ErrorType.Exception_Error,ex.getMessage());
        }
        //-----------------------

        boolean bOK = GetReceivedMsg(delayTime);
        if (!bOK) //如果没有返回消息，超时
        {
            return new ResultMsg(ErrorType.Communication_Timeout);
        }

        if (lastRevMSG.length() <18)
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        // 18 24位锁板
        // 02命令

        //5A5A010000020001181A
        if (!lastRevMSG.substring(0, 2).equals("5A")
                || !lastRevMSG.substring(2, 2+2).equals("5A")
                || !lastRevMSG.substring(12, 12+2).equals("00")
        )
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        //Invalid_Parameter
        if (lastRevMSG.substring(0, 2).equals("5A")
                && lastRevMSG.substring(2, 2+2).equals("5A")
                && lastRevMSG.substring(12, 12+2).equals("00")
        )
        {

        }
        else    if (lastRevMSG.substring(0, 2).equals("5A")
                && lastRevMSG.substring(2, 2+2).equals("5A")
                && lastRevMSG.substring(12, 12+2).equals("01")
        )
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }
        else    if (lastRevMSG.substring(0, 2).equals("5A")
                && lastRevMSG.substring(2, 2+2).equals("5A")
                && lastRevMSG.substring(12, 12+2).equals("02")
        )
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication data error");
        }
        else    if (lastRevMSG.substring(0, 2).equals("5A")
                && lastRevMSG.substring(2, 2+2).equals("5A")
                && lastRevMSG.substring(12, 12+2).equals("03")
        )
        {
            return new ResultMsg(ErrorType.Communication_Error,"Lock Board firmware error");
        }
        else    if (lastRevMSG.substring(0, 2).equals("5A")
                && lastRevMSG.substring(2, 2+2).equals("5A")
                && lastRevMSG.substring(12, 12+2).equals("04")
        )
        {
            return new ResultMsg(ErrorType.Communication_Error,"Opening another lock");
        }
        else
        {
            return new ResultMsg(ErrorType.Unknown_Error);
        }


        //5A5A010000020001181A
        if (lastRevMSG.length() != 20)
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        int count = 0;

        try{
            count  = Integer.parseInt(lastRevMSG.substring(16, 16+2),16);

        }  catch (Exception e){

        }

        return new ResultMsg(ErrorType.No_Error,"",count);
    }


    /**
     * 开箱
     * @param box 柜子锁板编号
     * @param door 柜子电磁锁编号
     * @param delayTime 命令超时等待
     * @return 0成功，其他失败
     */
    public ResultMsg OpenBox(int box, int door, long delayTime){
        synchronized (SerialServer.SERIAL_LOCK) {
            lastRevMSG = "";
            lastRevMSGIsOk = false;

            if (!initDll)
            {
                return new ResultMsg(ErrorType.No_Init);
            }

            if (lockBoardType == LockBoardType.ATZL)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATJM)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATAT)
            {
                return OpenBoxAT(box, door, delayTime);
            }
            else
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
        }
    }

    private ResultMsg OpenBoxAT(int box, int door, long delayTime){

        if (box < 1 || box > MAX_BOX_NUM)
        {
            return  new ResultMsg(ErrorType.Invalid_Parameter);
        }

        if (door < 1 || door > MAX_DOOR_NUM)
        {
            return  new ResultMsg(ErrorType.Invalid_Parameter);

        }

        StringBuilder sb = new StringBuilder();

        int nByte1 = 0x5A; //固定
        int nByte2 = 0x5A; //固定
        int nByte3 = 0x00; //固定  源地址
        int nByte4 = box;  //      目的地址
        int nByte5 = 0x00;  //固定 序号
        int nByte6 = 0x04;  //     命令 开锁
        int nByte7 = 0x00;  //固定 结果
        int nByte8 = 0x01;  //     数据长度
        int nByte9 = door;  //     数据
        int nByteXor = nByte3 ^ nByte4 ^ nByte5 ^ nByte6 ^ nByte7 ^ nByte8 ^ nByte9;  //     数据

        sb.append(String.format("%02X", nByte1));
        sb.append(String.format("%02X", nByte2));
        sb.append(String.format("%02X", nByte3));
        sb.append(String.format("%02X", nByte4));
        sb.append(String.format("%02X", nByte5));
        sb.append(String.format("%02X", nByte6));
        sb.append(String.format("%02X", nByte7));
        sb.append(String.format("%02X", nByte8));
        sb.append(String.format("%02X", nByte9));
        sb.append(String.format("%02X", nByteXor));

        //5A5A0001000400010105
        String strCMD = sb.toString();
        try
        {
            Log.i("LockTest", ">> " + strCMD);
            sendHex(strCMD);
        }
        catch (Exception ex)
        {
            return  new ResultMsg(ErrorType.Exception_Error,ex.getMessage());
        }
        //-----------------------

        boolean bOK = GetReceivedMsg(delayTime);
        if (!bOK) //如果没有返回消息，超时
        {
            return new ResultMsg(ErrorType.Communication_Timeout);
        }

        String reply = lastRevMSG;
        if (reply == null) {
            reply = "";
        }
        reply = reply.trim().toUpperCase();
        Log.i("LockTest", "<< " + reply);

        if (reply.length() < 18 || (reply.length() % 2) != 0)
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        if (!reply.startsWith("5A5A"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        // Verify XOR checksum (bytes 2 .. len-2), board ID (byte 2), and command code (byte 5 == 0x04)
        int replyBoardId;
        int replyCmd;
        try {
            int computedXor = 0;
            for (int i = 4; i < reply.length() - 2; i += 2) {
                computedXor ^= Integer.parseInt(reply.substring(i, i + 2), 16);
            }
            int packetXor = Integer.parseInt(reply.substring(reply.length() - 2), 16);
            if (computedXor != packetXor) {
                return new ResultMsg(ErrorType.Communication_Error, "Controller reply checksum mismatch");
            }

            replyBoardId = Integer.parseInt(reply.substring(4, 6), 16);
            replyCmd = Integer.parseInt(reply.substring(10, 12), 16);
        } catch (NumberFormatException hexErr) {
            return new ResultMsg(ErrorType.Communication_Error, "Invalid hex payload in controller reply");
        }

        if (replyBoardId != box) {
            return new ResultMsg(ErrorType.Communication_Error, "Reply board ID mismatch");
        }
        if (replyCmd != 0x04) {
            return new ResultMsg(ErrorType.Communication_Error, "Reply command code mismatch");
        }

        // 00 开门 02 锁门 11 锁没接
        //5A5A010000040002010107
        //5A5A010000040002020005
        //5A5A01000004020007
        String statusCode = reply.substring(12, 14);
        if (statusCode.equals("00"))
        {
            if (reply.length() != 22 || !reply.substring(14, 16).equals("02"))
            {
                return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
            }
            try {
                int replyDoor = Integer.parseInt(reply.substring(16, 18), 16);
                if (replyDoor != door) {
                    return new ResultMsg(ErrorType.Communication_Error, "Reply door number mismatch");
                }
            } catch (NumberFormatException hexErr) {
                return new ResultMsg(ErrorType.Communication_Error, "Invalid door number in controller reply");
            }
            return new ResultMsg(ErrorType.No_Error);
        }
        else if (statusCode.equals("01"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }
        else if (statusCode.equals("02"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication data error");
        }
        else if (statusCode.equals("03"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Lock Board firmware error");
        }
        else if (statusCode.equals("04"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Opening another lock");
        }
        else
        {
            return new ResultMsg(ErrorType.Unknown_Error);
        }
    }


    /**
     * 查询箱门状态
     * @param box
     * @param door
     * @param delayTime
     * @return
     */
    public ResultMsg IsBoxOpen(int box, int door,  long delayTime)
    {
        synchronized (SerialServer.SERIAL_LOCK) {
            lastRevMSG = "";
            lastRevMSGIsOk = false;

            if (!initDll)
            {
                return new ResultMsg(ErrorType.No_Init);
            }

            if (lockBoardType == LockBoardType.ATZL)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATJM)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATAT)
            {
                return IsBoxOpenAT(box, door, delayTime);
            }
            else
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
        }
    }

    private ResultMsg IsBoxOpenAT(int box, int door, long delayTime)
    {

        if (box < 1 || box > MAX_BOX_NUM)
        {
            return new ResultMsg(ErrorType.Invalid_Parameter);
        }

        if (door < 1 || door > MAX_DOOR_NUM)
        {
            return new ResultMsg(ErrorType.Invalid_Parameter);
        }

        StringBuilder sb = new StringBuilder();

        int nByte1 = 0x5A; //固定
        int nByte2 = 0x5A; //固定
        int nByte3 = 0x00; //固定  源地址
        int nByte4 = box;  //      目的地址
        int nByte5 = 0x00;  //固定 序号
        int nByte6 = 0x06;  //     命令 开锁
        int nByte7 = 0x00;  //固定 结果
        int nByte8 = 0x01;  //     数据长度
        int nByte9 = door;  //     数据
        int nByteXor = nByte3 ^ nByte4 ^ nByte5 ^ nByte6 ^ nByte7 ^ nByte8 ^ nByte9;  //     数据

        sb.append(String.format("%02X", nByte1));
        sb.append(String.format("%02X", nByte2));
        sb.append(String.format("%02X", nByte3));
        sb.append(String.format("%02X", nByte4));
        sb.append(String.format("%02X", nByte5));
        sb.append(String.format("%02X", nByte6));
        sb.append(String.format("%02X", nByte7));
        sb.append(String.format("%02X", nByte8));
        sb.append(String.format("%02X", nByte9));
        sb.append(String.format("%02X", nByteXor));

        String strCMD = sb.toString();
        try
        {
            sendHex(strCMD);
        }
        catch (Exception ex)
        {
            return new ResultMsg(ErrorType.Exception_Error,ex.getMessage());
        }
        //-----------------------

        boolean bOK = GetReceivedMsg(delayTime);
        if (!bOK) //如果没有返回消息，超时
        {
            return new ResultMsg(ErrorType.Communication_Timeout);
        }

        // Snapshot volatile lastRevMSG once so incoming serial bytes cannot mutate mid-parse.
        // Matches OpenBoxAT (0x04) frame validation: header 5A5A, XOR checksum, board ID, cmd 0x06.
        String reply = lastRevMSG;
        if (reply == null) {
            reply = "";
        }
        reply = reply.trim().toUpperCase();

        if (reply.length() < 18 || (reply.length() % 2) != 0)
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        if (!reply.startsWith("5A5A"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        int replyBoardId;
        int replyCmd;
        try {
            int computedXor = 0;
            for (int i = 4; i < reply.length() - 2; i += 2) {
                computedXor ^= Integer.parseInt(reply.substring(i, i + 2), 16);
            }
            int packetXor = Integer.parseInt(reply.substring(reply.length() - 2), 16);
            if (computedXor != packetXor) {
                return new ResultMsg(ErrorType.Communication_Error, "Controller reply checksum mismatch");
            }

            replyBoardId = Integer.parseInt(reply.substring(4, 6), 16);
            replyCmd = Integer.parseInt(reply.substring(10, 12), 16);
        } catch (NumberFormatException hexErr) {
            return new ResultMsg(ErrorType.Communication_Error, "Invalid hex payload in controller reply");
        }

        if (replyBoardId != box) {
            return new ResultMsg(ErrorType.Communication_Error, "Reply board ID mismatch");
        }
        if (replyCmd != 0x06) {
            return new ResultMsg(ErrorType.Communication_Error, "Reply command code mismatch");
        }

        // 00 开门 02 锁门 11 锁没接
        //5A5A010000060002030006
        //5A5A010000060002020007
        //5A5A010000060002010105
        String statusCode = reply.substring(12, 14);
        if (statusCode.equals("00"))
        {
            if (reply.length() != 22 || !reply.substring(14, 16).equals("02"))
            {
                return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
            }
            try {
                int replyDoor = Integer.parseInt(reply.substring(16, 18), 16);
                if (replyDoor != door) {
                    return new ResultMsg(ErrorType.Communication_Error, "Reply door number mismatch");
                }
            } catch (NumberFormatException hexErr) {
                return new ResultMsg(ErrorType.Communication_Error, "Invalid door number in controller reply");
            }

            // Preserve verified ATAT polarity: "00" -> LockStatus.Close (physically OPEN in LockerModule),
            // non-"00" (e.g. "01"/"02") -> LockStatus.Open (physically CLOSED in LockerModule).
            LockStatus result;
            if (reply.substring(18, 20).equals("00"))
            {
                result = LockStatus.Close;
            }
            else
            {
                result = LockStatus.Open;
            }

            return new ResultMsg(ErrorType.No_Error,"",result);
        }
        else if (statusCode.equals("01"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }
        else if (statusCode.equals("02"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication data error");
        }
        else if (statusCode.equals("03"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Lock Board firmware error");
        }
        else if (statusCode.equals("04"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Opening another lock");
        }
        else
        {
            return new ResultMsg(ErrorType.Unknown_Error);
        }
    }

    /**
     * 查询箱门所有状态
     * @param box 柜子锁板编号
     * @param delayTime 命令超时等待
     * @return
     */
    public ResultMsg IsBoxsOpen(int box,   long delayTime)
    {
        synchronized (SerialServer.SERIAL_LOCK) {
            lastRevMSG = "";
            lastRevMSGIsOk = false;

            if (!initDll)
            {
                return new ResultMsg(ErrorType.No_Init);
            }

            if (lockBoardType == LockBoardType.ATZL)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);

            }
            else if (lockBoardType == LockBoardType.ATJM)
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
            else if (lockBoardType == LockBoardType.ATAT)
            {
                return IsBoxsOpenAT(box, delayTime);
            }
            else
            {
                return new ResultMsg(ErrorType.Invalid_Lock_Board_Type);
            }
        }
    }
    private ResultMsg IsBoxsOpenAT(int box, long delayTime)
    {
        if (box < 1 || box > MAX_BOX_NUM)
        {
            return new ResultMsg(ErrorType.Invalid_Parameter);
        }

        StringBuilder sb = new StringBuilder();

        int nByte1 = 0x5A; //固定
        int nByte2 = 0x5A; //固定
        int nByte3 = 0x00; //固定  源地址
        int nByte4 = box;  //      目的地址
        int nByte5 = 0x00;  //固定 序号
        int nByte6 = 0x07;  //     命令 开锁
        int nByte7 = 0x00;  //固定 结果
        int nByte8 = 0x00;  //     数据长度
        //int nByte9 = door;  //     数据
        //int nByteXor = nByte3 ^ nByte4 ^ nByte5 ^ nByte6 ^ nByte7 ^ nByte8 ^ nByte9;  //     数据
        int nByteXor = nByte3 ^ nByte4 ^ nByte5 ^ nByte6 ^ nByte7 ^ nByte8;  //     数据

        sb.append(String.format("%02X", nByte1));
        sb.append(String.format("%02X", nByte2));
        sb.append(String.format("%02X", nByte3));
        sb.append(String.format("%02X", nByte4));
        sb.append(String.format("%02X", nByte5));
        sb.append(String.format("%02X", nByte6));
        sb.append(String.format("%02X", nByte7));
        sb.append(String.format("%02X", nByte8));
        //sb.append(String.format("%02X", nByte9));
        sb.append(String.format("%02X", nByteXor));

        String strCMD = sb.toString();


        try
        {
            sendHex(strCMD);
        }
        catch (Exception ex)
        {
            return new ResultMsg(ErrorType.Exception_Error,ex.getMessage());
        }
        //-----------------------

        boolean bOK = GetReceivedMsg(delayTime);
        if (!bOK) //如果没有返回消息，超时
        {
            return new ResultMsg(ErrorType.Communication_Timeout);
        }

        // Snapshot volatile lastRevMSG once and validate header 5A5A, XOR checksum,
        // board ID, and command code 0x07 (matching OpenBoxAT 0x04 hardening).
        String reply = lastRevMSG;
        if (reply == null) {
            reply = "";
        }
        reply = reply.trim().toUpperCase();

        if (reply.length() < 18 || (reply.length() % 2) != 0)
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        if (!reply.startsWith("5A5A"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        int replyBoardId;
        int replyCmd;
        try {
            int computedXor = 0;
            for (int i = 4; i < reply.length() - 2; i += 2) {
                computedXor ^= Integer.parseInt(reply.substring(i, i + 2), 16);
            }
            int packetXor = Integer.parseInt(reply.substring(reply.length() - 2), 16);
            if (computedXor != packetXor) {
                return new ResultMsg(ErrorType.Communication_Error, "Controller reply checksum mismatch");
            }

            replyBoardId = Integer.parseInt(reply.substring(4, 6), 16);
            replyCmd = Integer.parseInt(reply.substring(10, 12), 16);
        } catch (NumberFormatException hexErr) {
            return new ResultMsg(ErrorType.Communication_Error, "Invalid hex payload in controller reply");
        }

        if (replyBoardId != box) {
            return new ResultMsg(ErrorType.Communication_Error, "Reply board ID mismatch");
        }
        if (replyCmd != 0x07) {
            return new ResultMsg(ErrorType.Communication_Error, "Reply command code mismatch");
        }

        String statusCode = reply.substring(12, 14);
        if (statusCode.equals("00"))
        {
            // Valid reply status; parse door status bitmask below.
        }
        else if (statusCode.equals("01"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }
        else if (statusCode.equals("02"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication data error");
        }
        else if (statusCode.equals("03"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Lock Board firmware error");
        }
        else if (statusCode.equals("04"))
        {
            return new ResultMsg(ErrorType.Communication_Error,"Opening another lock");
        }
        else
        {
            return new ResultMsg(ErrorType.Unknown_Error);
        }

        if (reply.length() != 22 && reply.length() != 24 && reply.length() != 32)
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }

        String dataLenHex = reply.substring(14, 16);

        // Size each returned array strictly to the doors actually decoded from the board frame
        // (16 for "02", 24 for "03", and 24 for the 3 lock-status bytes of "07") instead of
        // pre-filling 50 slots with LockStatus.Close — otherwise any door count above the board's
        // actual frame size would falsely report DOOR OPEN on our ATAT hardware polarity.
        if (dataLenHex.equals("02") && reply.length() == 22)
        {
            LockStatus[] result = new LockStatus[16];
            for (int i = 0; i < 2; i++)
            {
                String sResult = Public.HextoBinary(reply.substring(16 + i * 2, 16 + i * 2 + 2));
                if (sResult == null || sResult.length() != 8) {
                    return new ResultMsg(ErrorType.Communication_Error, "Invalid binary door status payload");
                }
                // Preserve verified ATAT bit polarity: bit "0" -> LockStatus.Close (physically OPEN),
                // bit "1" -> LockStatus.Open (physically CLOSED).
                for (int j = 0; j < 8; j++)
                {
                    if (sResult.substring(8 - j - 1, 8 - j).equals("0"))
                    {
                        result[i * 8 + j] = LockStatus.Close;
                    }
                    else
                    {
                        result[i * 8 + j] = LockStatus.Open;
                    }
                }
            }
            return new ResultMsg(ErrorType.No_Error, "", result);
        }
        else if (dataLenHex.equals("03") && reply.length() == 24)
        {
            LockStatus[] result = new LockStatus[24];
            for (int i = 0; i < 3; i++)
            {
                String sResult = Public.HextoBinary(reply.substring(16 + i * 2, 16 + i * 2 + 2));
                if (sResult == null || sResult.length() != 8) {
                    return new ResultMsg(ErrorType.Communication_Error, "Invalid binary door status payload");
                }
                for (int j = 0; j < 8; j++)
                {
                    if (sResult.substring(8 - j - 1, 8 - j).equals("0"))
                    {
                        result[i * 8 + j] = LockStatus.Close;
                    }
                    else
                    {
                        result[i * 8 + j] = LockStatus.Open;
                    }
                }
            }
            return new ResultMsg(ErrorType.No_Error, "", result);
        }
        else if (dataLenHex.equals("07") && reply.length() == 32)
        {
            // Supplier SDK parses the first 3 lock-status bytes (24 doors) from the 7-byte frame;
            // keep array sized strictly to those 24 decoded doors so unbacked slots above 24
            // are never pre-filled with LockStatus.Close (false DOOR OPEN).
            LockStatus[] result = new LockStatus[24];
            for (int i = 0; i < 3; i++)
            {
                String sResult = Public.HextoBinary(reply.substring(16 + i * 2, 16 + i * 2 + 2));
                if (sResult == null || sResult.length() != 8) {
                    return new ResultMsg(ErrorType.Communication_Error, "Invalid binary door status payload");
                }
                for (int j = 0; j < 8; j++)
                {
                    if (sResult.substring(8 - j - 1, 8 - j).equals("0"))
                    {
                        result[i * 8 + j] = LockStatus.Close;
                    }
                    else
                    {
                        result[i * 8 + j] = LockStatus.Open;
                    }
                }
            }
            return new ResultMsg(ErrorType.No_Error, "", result);
        }
        else
        {
            return new ResultMsg(ErrorType.Communication_Error,"Communication protocol error");
        }
    }


    /**
     * 串口接收数据
     * @param ComRecData
     */
    @Override
    protected void onDataReceived(final ComBean ComRecData)
    {
        try
        {
            if (ComRecData == null || ComRecData.bRec == null) {
                return;
            }
            String hexMsg = Public.ByteArrToHex(ComRecData.bRec);
            if (hexMsg == null) {
                hexMsg = "";
            }
            // Assign volatile lastRevMSG BEFORE volatile lastRevMSGIsOk = true
            // to establish happens-before memory visibility for foreground callers.
            lastRevMSG = hexMsg.trim();
            lastRevMSGIsOk = true;

            Log.i("LockTest", lastRevMSG);
        }
        catch(Exception e)
        {
            lastRevMSGIsOk = false;
        }
    }
}
