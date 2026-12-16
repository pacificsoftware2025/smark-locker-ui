import * as mediaAdService from '../services/mediaAdService.js';

export async function handleListOperatorMediaAds(req, res, next) {
  try {
    const stationId = req.query && req.query.stationId ? String(req.query.stationId) : '';
    const items = await mediaAdService.listOperatorMediaAds(req.user.id, { stationId });
    return res.status(200).json({
      success: true,
      media: items,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

export async function handleCreateOperatorMediaAd(req, res, next) {
  try {
    const body = req.body || {};
    const item = await mediaAdService.createOperatorMediaAd({
      operatorId: req.user.id,
      stationId: body.stationId || '',
      title: body.title || '',
      displayDurationSec: body.displayDurationSec,
      sortOrder: body.sortOrder,
      isActive: body.isActive,
      file: req.file || null,
    });
    return res.status(201).json({
      success: true,
      message: 'Media uploaded successfully.',
      item,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

export async function handleUpdateOperatorMediaAd(req, res, next) {
  try {
    const body = req.body || {};
    const item = await mediaAdService.updateOperatorMediaAd({
      adId: req.params.id,
      operatorId: req.user.id,
      stationId: body.stationId,
      title: body.title,
      displayDurationSec: body.displayDurationSec,
      sortOrder: body.sortOrder,
      isActive: body.isActive,
    });
    return res.status(200).json({
      success: true,
      message: 'Media settings updated.',
      item,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

export async function handleDeleteOperatorMediaAd(req, res, next) {
  try {
    const result = await mediaAdService.deleteOperatorMediaAd({
      adId: req.params.id,
      operatorId: req.user.id,
    });
    return res.status(200).json({
      success: true,
      message: 'Media deleted.',
      ...result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}
