import React, { useEffect } from "react";
import { connect } from "react-redux";
import { Spin } from "antd";
import { resetNotification } from "../actions";
import { PageHeader } from "../components/ui";
import notify from "../utils/notify";
import { layout } from "../theme";
import "./PageLayout.css";

/** Page frame shared by all pages: title, subtitle, loading state and Redux notifications. */
function PageLayout({ requesting, notification, resetNotification, pageTitle, pageSubTitle, pageExtra, pageHelp, children }) {
  // Notifications sent through Redux (sagas): show each once, not on every render
  useEffect(() => {
    if (!notification) return;
    const { type, message } = notification;
    const title = type.charAt(0).toUpperCase() + type.slice(1);
    if (type === "error") notify.error(message, title);
    else (notify[type] || notify.info)(title, typeof message === "object" ? JSON.stringify(message) : message);
    resetNotification();
  }, [notification, resetNotification]);

  return (
    <div className="maip-page" style={{ maxWidth: layout.contentMaxWidth }}>
      <PageHeader title={pageTitle} subtitle={pageSubTitle} extra={pageExtra} help={pageHelp} />
      <div>
        {requesting ? <div style={{ textAlign: "center", padding: 48 }}><Spin tip="Loading..."><div /></Spin></div> : children}
      </div>
    </div>
  );
}

const mapPropsToStates = ({ requesting, notify }) => ({
  notification: notify,
  requesting,
});

const mapDispatchToProps = (dispatch) => ({
  resetNotification: () => dispatch(resetNotification()),
});

export default connect(mapPropsToStates, mapDispatchToProps)(PageLayout);
