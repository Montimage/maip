// watcher saga -> actions -> worker saga
import {
  call,
  put,
  takeEvery,
} from 'redux-saga/effects';

import {
  requestBuildStatus,
  requestBuildModel,
} from '../api';
import {
  setNotification,
  setBuildStatus,
} from '../actions';


function* handleRequestBuildStatus() {
  try {
    const status = yield call(() => requestBuildStatus());
    // dispatch data
    yield put(setBuildStatus(status));
  } catch (error) {
    // dispatch error
    yield put(setNotification({ type: "error", message: error }));
  }
}

function* handleRequestBuildModel(action) {
  try {
    const { datasets, ratio, params } = action.payload;
    const buildStatus = yield call(() => requestBuildModel(datasets, ratio, params));
    yield put(setBuildStatus(buildStatus));
    //yield put(setNotification({type: 'success', message: `Build a model!`}));
    // dispatch data
  } catch (error) {
    // dispatch error
    yield put(setNotification({ type: 'error', message: error.message || String(error) }));
    yield put(setBuildStatus({ isRunning: false, lastError: error.message || String(error), failedToStart: true }));
  }
}

function* watchDatasets() {
  yield takeEvery('REQUEST_BUILD_STATUS', handleRequestBuildStatus);
  yield takeEvery('REQUEST_BUILD_MODEL', handleRequestBuildModel);
}

export default watchDatasets;