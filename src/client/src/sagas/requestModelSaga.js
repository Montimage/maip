// watcher saga -> actions -> worker saga
import { call, put, takeEvery } from 'redux-saga/effects';

import { requestAllModels } from '../api';
import { setNotification, setAllModels } from '../actions';

function* handleRequestAllModels() {
  try {
    const allModels = yield call(() => requestAllModels());
    yield put(setAllModels(allModels));
  } catch (error) {
    yield put(setNotification({ type: 'error', message: error.message || String(error) }));
  }
}

function* watchModels() {
  yield takeEvery('REQUEST_ALL_MODELS', handleRequestAllModels);
}

export default watchModels;
