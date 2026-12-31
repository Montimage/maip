import React, { useEffect, useRef } from 'react';
import { useThemeMode } from '../../components/ThemeMode';
import { colors } from '../../theme';

// Network Topology Graph Component using vis-network
const NetworkTopologyGraph = ({ nodes, edges }) => {
  const containerRef = useRef(null);
  const networkRef = useRef(null);
  // vis-network draws on a canvas: node labels need a real color, not a CSS variable
  const { isDark } = useThemeMode();

  useEffect(() => {
    if (!containerRef.current || !nodes || nodes.length === 0) return;

    // Dynamically import vis-network
    import('vis-network/standalone').then((vis) => {
      const Network = vis.Network;
      const DataSet = vis.DataSet;

      // Prepare nodes data
      const nodesData = new DataSet(
        nodes.map(node => ({
          id: node.id,
          label: node.label,
          title: node.title || node.label,
          value: node.value || 1,
          shape: 'dot',
          color: {
            background: colors.primary,
            border: '#0050b3',
            highlight: {
              background: '#40a9ff',
              border: '#096dd9',
            },
          },
        }))
      );

      // Prepare edges data
      const edgesData = new DataSet(
        edges.map(edge => ({
          id: edge.id,
          from: edge.from,
          to: edge.to,
          title: edge.title || `${edge.from} → ${edge.to}`,
          value: edge.value || 1,
          arrows: 'to',
          color: {
            color: '#d9d9d9',
            highlight: colors.primary,
          },
        }))
      );

      const data = {
        nodes: nodesData,
        edges: edgesData,
      };

      const options = {
        nodes: {
          shape: 'dot',
          scaling: {
            min: 10,
            max: 30,
            label: {
              enabled: true,
              min: 10,
              max: 14,
            },
          },
          font: {
            size: 12,
            face: 'Arial',
            color: isDark ? 'rgba(255, 255, 255, 0.85)' : 'rgba(0, 0, 0, 0.85)',
          },
        },
        edges: {
          width: 1,
          smooth: {
            type: 'continuous',
            roundness: 0.5,
          },
          arrows: {
            to: {
              enabled: true,
              scaleFactor: 0.5,
            },
          },
        },
        physics: {
          enabled: true,
          stabilization: {
            enabled: true,
            iterations: 100,
          },
          barnesHut: {
            gravitationalConstant: -2000,
            centralGravity: 0.3,
            springLength: 95,
            springConstant: 0.04,
            damping: 0.09,
          },
        },
        interaction: {
          hover: true,
          tooltipDelay: 200,
          navigationButtons: true,
          keyboard: true,
        },
      };

      // Create network
      networkRef.current = new Network(containerRef.current, data, options);

    }).catch((error) => {
      console.error('Error loading vis-network:', error);
    });

    // Cleanup
    return () => {
      if (networkRef.current) {
        networkRef.current.destroy();
        networkRef.current = null;
      }
    };
  }, [nodes, edges, isDark]);

  return (
    <div 
      ref={containerRef} 
      style={{ 
        height: '500px', 
        border: '1px solid var(--maip-border)',
        borderRadius: '4px',
        background: 'var(--maip-bg-subtle)',
      }} 
    />
  );
};

export default NetworkTopologyGraph;
