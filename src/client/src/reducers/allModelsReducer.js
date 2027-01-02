import { createReducer } from "redux-act";

import { setAllModels } from "../actions";

export default createReducer({
  [setAllModels]: (state, models) => (Array.isArray(models) ? models : []),
}, []);
