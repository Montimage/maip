/**
 * One way to tell the user what happened, across the platform:
 *   notify.success('Model built', 'model_3 is ready')
 *   notify.error(err, 'Prediction failed')       // err: string, Error or API response
 *   notify.warning(...), notify.info(...)
 * Errors stay until closed; other messages close after a few seconds. Uses antd's notification,
 * which follows the light / dark theme (see components/ThemeMode.js).
 */
import { notification } from 'antd';

/** Readable text from whatever an API call or a catch block gives us. */
export function errorMessage(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (error.error && typeof error.error === 'string') return error.error;
  if (error.message && typeof error.message === 'string') return error.message;
  try { return JSON.stringify(error); } catch (e) { return String(error); }
}

const show = (type, duration) => (title, description, opts = {}) => notification[type]({
  message: title,
  description,
  duration,
  placement: 'topRight',
  ...opts,
});

const notify = {
  success: show('success', 4),
  info: show('info', 4),
  warning: show('warning', 6),
  error: (error, title = 'Error', opts = {}) => notification.error({
    message: title,
    description: errorMessage(error),
    duration: 0,
    placement: 'topRight',
    ...opts,
  }),
};

export default notify;
