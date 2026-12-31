import React, { useState, useEffect } from 'react';
import { Layout, Button, Row, Col, Card, Typography, Space } from 'antd';
import {
  ApiOutlined, LineChartOutlined, FileTextOutlined, PlayCircleOutlined, LoginOutlined, BlockOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import './LandingPage.css';
import { colors } from '../theme';

// Hero buttons: white on the purple banner in both modes
const HERO_BUTTON = {
  height: 38, padding: '0 20px', fontSize: 15, background: '#fff', color: colors.primary,
  border: `1px solid ${colors.primary}`, display: 'flex', alignItems: 'center', justifyContent: 'center',
};

const { Content } = Layout;
const { Title, Paragraph, Text } = Typography;

const LandingPage = () => {
  const navigate = useNavigate();
  const [currentLogoIndex, setCurrentLogoIndex] = useState(0);

  const projects = [
    {
      name: 'SPATIAL',
      grantNumber: '101021808',
      description: 'Achieving trustworthy, transparent and explainable AI for cybersecurity solutions through data privacy, resilience engineering, and legal-ethical accountability.',
      logo: '/img/logo-spatial.png',
      website: 'https://spatial-h2020.eu/'
    },
    {
      name: 'AI4CYBER',
      grantNumber: '101070450',
      description: 'AI-powered cybersecurity solutions for enhanced threat detection and response capabilities.',
      logo: '/img/logo-ai4cyber.png',
      website: 'https://ai4cyber.eu/'
    },
    {
      name: 'PUZZLE',
      grantNumber: '883540',
      description: 'Pluggable Social Platform focusing on cybersecurity analytics, blockchain technologies, threat intelligence, and distributed machine learning for SMEs.',
      logo: '/img/logo-puzzle.svg',
      website: 'https://puzzle-h2020.com/'
    },
    {
      name: 'CyberSuite',
      grantNumber: '101145861',
      description: 'Uptake of Innovative Security-as-a-Service Solutions for SMEs, providing an easily accessible marketplace for cybersecurity services with seamless integration.',
      logo: '/img/logo-cybersuite.png',
      website: 'https://cybersuiteproject.eu/'
    },
    {
      name: 'ResilMesh',
      grantNumber: '101119681',
      description: 'Situation Aware Enabled Cyber Resilience for Dispersed, Heterogeneous Cyber Systems, securing critical infrastructure and smart systems.',
      logo: '/img/logo-resilmesh.png',
      website: 'https://resilmesh.eu/'
    },
    {
      name: 'NATWORK',
      grantNumber: '101139285',
      description: 'Net-Zero self-adaptive activation of distributed self-resilient augmented services - a bio-inspired cybersecurity framework for 6G networks with AI integration.',
      logo: '/img/logo-natwork.png',
      website: 'https://natwork-project.eu/'
    }
  ];

  // Auto-slide projects every 4 seconds
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentLogoIndex((prevIndex) => 
        (prevIndex + 1) % projects.length
      );
    }, 4000);

    return () => clearInterval(interval);
  }, [projects.length]);

  const features = [
    {
      title: 'Deep Packet Inspection (DPI)',
      description: 'Analyze encrypted network traffic without decryption using advanced DPI techniques and protocol analysis.'
    },
    {
      title: 'Real-Time Detection',
      description: 'Advanced ML models detect network anomalies and security threats in real-time with high accuracy and minimal false positives.'
    },
    {
      title: 'Rule-Based Detection',
      description: 'Flexible rule engine for custom detection logic, threshold-based alerts, and compliance monitoring.'
    },
    {
      title: 'Root Cause Analysis',
      description: 'SHAP and LIME explanations provide comprehensive root cause analysis and feature importance for every detection.'
    },
    {
      title: 'Automated Response with SOAR',
      description: 'Integrate with SOAR platforms for automated incident response, threat mitigation, and orchestrated security workflows.'
    },
    {
      title: 'LLM-Powered Insights',
      description: 'Leverage Large Language Models for intelligent threat analysis, natural language queries, and automated report generation.'
    },
    {
      title: 'Model Monitoring',
      description: 'Track model performance with accountability and resilience metrics, drift detection, and production monitoring.'
    },
    {
      title: 'Explainable AI (XAI)',
      description: 'Transparent AI decisions with SHAP, LIME, and feature attribution for compliance and trust.'
    }
  ];

  return (
    <Layout>
      <Content>
        {/* Hero Section */}
        <div className="hero-section">
          <div className="hero-content">
            <Title level={1} className="hero-title">
              Montimage AI Platform (MAIP)
            </Title>
            <Title level={4} className="hero-subtitle" style={{ fontWeight: 400 }}>
              AI-Powered Network Anomaly Detection with Explainable Intelligence
            </Title>
            <Paragraph className="hero-description" style={{ fontSize: 15, maxWidth: 860, margin: '0 auto 24px' }}>
              MAIP provides AI-based analysis of network events captured by the Montimage Monitoring Tools (MMT). 
              Protect your network infrastructure with advanced machine learning models that detect and respond to 
              network threats and anomalies in real-time. Get early warnings, understand root causes, and automate responses.
            </Paragraph>
            <Space size="middle" style={{ display: 'flex', justifyContent: 'center' }} wrap>
              <Button 
                size="middle" 
                icon={<ApiOutlined />}
                onClick={() => navigate('/dpi')}
                style={HERO_BUTTON}
              >
                Try Traffic Analysis
              </Button>
              <Button 
                size="middle" 
                icon={<BlockOutlined />}
                onClick={() => navigate('/models/all')}
                style={HERO_BUTTON}
              >
                Explore Models
              </Button>
              <Button 
                size="middle" 
                icon={<LineChartOutlined />}
                onClick={() => navigate('/predict')}
                style={HERO_BUTTON}
              >
                Try Prediction
              </Button>
              <Button 
                size="middle" 
                icon={<LoginOutlined />}
                onClick={() => navigate('/sign-in')}
                style={HERO_BUTTON}
              >
                Login
              </Button>
              <Button 
                size="middle" 
                icon={<FileTextOutlined />}
                href="https://strongcourage.notion.site/Hands-On-ACAS-Tool-Testing-2991f0954df88047a537e2a585e857f8"
                target="_blank"
                rel="noopener noreferrer"
                style={HERO_BUTTON}
              >
                Documentation
              </Button>
              <Button 
                size="middle" 
                icon={<PlayCircleOutlined />}
                href="https://drive.google.com/file/d/1BG1DVjE6xJM97UyN5vWRvpKUH_d9lrSa/view"
                target="_blank"
                rel="noopener noreferrer"
                style={HERO_BUTTON}
              >
                Video Demo
              </Button>
            </Space>
          </div>
        </div>

        {/* Features Section */}
        <div className="features-section">
          <div className="section-container">
            <Title level={3} style={{ textAlign: 'center', marginBottom: 8 }}>
              Key Features
            </Title>
            <Paragraph type="secondary" style={{ textAlign: 'center', fontSize: 15, marginBottom: 24 }}>
              Comprehensive network security powered by cutting-edge AI technology
            </Paragraph>
            <Row gutter={[16, 16]}>
              {features.map((feature, index) => (
                <Col xs={24} sm={12} lg={6} key={index}>
                  <Card 
                    hoverable 
                    className="feature-card"
                    style={{ height: '100%' }}
                  >
                    <Title level={5} style={{ marginTop: 0 }}>{feature.title}</Title>
                    <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                      {feature.description}
                    </Paragraph>
                  </Card>
                </Col>
              ))}
            </Row>
          </div>
        </div>

        {/* About This Project - Projects Carousel */}
        <div className="projects-section">
          <div className="section-container">
            <Title level={3} style={{ textAlign: 'center', marginBottom: 8 }}>
              About This Project
            </Title>
            <Paragraph type="secondary" style={{ textAlign: 'center', fontSize: 15, maxWidth: 800, margin: '0 auto 24px' }}>
              MAIP provides anomaly detection and response capabilities for encrypted network
              traffic. This work has been funded by the European Union's Horizon 
              Programme through multiple research projects.
            </Paragraph>

            {/* Projects Carousel */}
            <div className="projects-carousel">
              <div className="projects-slider">
                {projects.map((project, index) => (
                  <div
                    key={index}
                    className={`project-slide ${index === currentLogoIndex ? 'active' : ''}`}
                  >
                    <Card 
                      className="project-card"
                      hoverable
                    >
                      <Row gutter={[24, 24]} align="middle">
                        <Col xs={24} md={10}>
                          <div className="project-logo-container">
                            {project.logo ? (
                              project.website ? (
                                <a href={project.website} target="_blank" rel="noopener noreferrer">
                                  <img
                                    src={project.logo}
                                    alt={`${project.name} Logo`}
                                    className="project-card-logo"
                                  />
                                </a>
                              ) : (
                                <img
                                  src={project.logo}
                                  alt={`${project.name} Logo`}
                                  className="project-card-logo"
                                />
                              )
                            ) : (
                              <div className="project-placeholder-logo">
                                <Title level={3} style={{ color: colors.primary, margin: 0 }}>
                                  {project.name}
                                </Title>
                              </div>
                            )}
                          </div>
                        </Col>
                        <Col xs={24} md={14}>
                          <Space direction="vertical" size="small" style={{ width: '100%' }}>
                            <Title level={3} style={{ marginBottom: 8 }}>
                              {project.name}
                            </Title>
                            <Text type="secondary" style={{ fontSize: 15 }}>
                              Grant N° {project.grantNumber}
                            </Text>
                            <Paragraph style={{ fontSize: 15, marginTop: 16, marginBottom: 16 }}>
                              {project.description}
                            </Paragraph>
                            {project.website && (
                              <Button 
                                type="primary"
                                href={project.website} 
                                target="_blank"
                              >
                                Visit Project Website →
                              </Button>
                            )}
                          </Space>
                        </Col>
                      </Row>
                    </Card>
                  </div>
                ))}
              </div>
              
              {/* Carousel indicators */}
              <div className="carousel-indicators">
                {projects.map((_, index) => (
                  <span
                    key={index}
                    className={`indicator ${index === currentLogoIndex ? 'active' : ''}`}
                    onClick={() => setCurrentLogoIndex(index)}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </Content>
    </Layout>
  );
};

export default LandingPage;