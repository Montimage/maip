import React, { useEffect } from "react";
import { connect } from "react-redux";
import { notification, Spin, Typography } from "antd";
import { resetNotification } from "../actions";
import { layout } from "../theme";
import "./styles.css";

const { Title, Paragraph } = Typography;

/** Page frame shared by all pages: title, subtitle, loading state and Redux notifications. */
function LayoutPage({ requesting, notify, resetNotification, pageTitle, pageSubTitle, children }) {
  // Show a notification once per change, not on every render
  useEffect(() => {
    if (!notify) return;
    notification[notify.type]({
      message: notify.type.toUpperCase(),
      description: typeof notify.message === "object" ? JSON.stringify(notify.message) : notify.message,
    });
    resetNotification();
  }, [notify, resetNotification]);

  return (
    <div className="maip-page" style={{ maxWidth: layout.contentMaxWidth }}>
      {(pageTitle || pageSubTitle) && (
        <div className="maip-page-header">
          {pageTitle && <Title level={2} style={{ margin: 0 }}>{pageTitle}</Title>}
          {pageSubTitle && <Paragraph type="secondary" style={{ margin: "4px 0 0" }}>{pageSubTitle}</Paragraph>}
        </div>
      )}
      <div>
        {requesting ? <div style={{ textAlign: "center", padding: 48 }}><Spin tip="Loading..."><div /></Spin></div> : children}
      </div>
    </div>
  );
}

const mapPropsToStates = ({ requesting, notify }) => ({
  notify,
  requesting,
});

const mapDispatchToProps = (dispatch) => ({
  resetNotification: () => dispatch(resetNotification()),
});

export default connect(mapPropsToStates, mapDispatchToProps)(LayoutPage);
