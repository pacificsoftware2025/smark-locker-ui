import * as faceTestService from '../services/faceTestService.js';

export async function handleEnrollFaceTest(req, res, next) {
  try {
    const { personName, cameraSource, embedding, doorNumber } = req.body || {};
    const record = await faceTestService.enrollTestFace({ personName, cameraSource, embedding, doorNumber });
    return res.status(201).json({
      success: true,
      message: `Face enrolled for ${record.person_name}.`,
      data: record,
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
}

export async function handleVerifyFaceTest(req, res, next) {
  try {
    const { embedding, doorNumber } = req.body || {};
    const result = await faceTestService.verifyTestFace({ embedding, doorNumber });
    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
}

export async function handleListFaceTests(req, res, next) {
  try {
    const rows = await faceTestService.listTestFaces();
    return res.status(200).json({
      success: true,
      count: rows.length,
      data: rows,
    });
  } catch (err) {
    next(err);
  }
}

export async function handleClearFaceTests(req, res, next) {
  try {
    await faceTestService.clearTestFaces();
    return res.status(200).json({
      success: true,
      message: 'face_scan_testing table cleared.',
    });
  } catch (err) {
    next(err);
  }
}
