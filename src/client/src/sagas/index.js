import { all } from "redux-saga/effects";

import requestModelSaga from "./requestModelSaga";
import requestReportSaga from "./requestReportSaga";

function* rootSaga() {
  yield all([
    requestModelSaga(),
    requestReportSaga(),
  ]);
}

export default rootSaga;
