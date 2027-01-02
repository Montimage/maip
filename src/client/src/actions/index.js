import { createAction } from 'redux-act';

// The store keeps only what several pages share: notifications, the model list and the report
// list. Jobs (build, retrain, predict, XAI, attacks) are followed by the pages themselves with
// utils/jobs.js.

// Notification
export const setNotification = createAction('SET_NOTIFICATION');
export const resetNotification = createAction('RESET_NOTIFICATION');

// All models
export const requestAllModels = createAction('REQUEST_ALL_MODELS');
export const setAllModels = createAction('SET_ALL_MODELS');

// All reports
export const requestAllReports = createAction('REQUEST_ALL_REPORTS');
export const setAllReports = createAction('SET_ALL_REPORTS');
