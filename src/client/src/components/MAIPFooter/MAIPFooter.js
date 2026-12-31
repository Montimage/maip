import React from "react";
import { Layout } from "antd";
import VERSION from "../../version";

const { Footer } = Layout;

// Light footer at the end of the page content; only the header uses the dark theme
const MAIPFooter = () => (
  <Footer
    style={{
      textAlign: "center",
      color: "var(--maip-text-secondary)",
      fontSize: 13,
      padding: "12px 24px",
      borderTop: "1px solid var(--maip-border)",
    }}
  >
    MAIP © {new Date().getFullYear()} · Developed by{" "}
    <a href="https://www.montimage.com" target="_blank" rel="noopener noreferrer">Montimage</a>
    {" "}· Version {VERSION}
  </Footer>
);

export default MAIPFooter;
