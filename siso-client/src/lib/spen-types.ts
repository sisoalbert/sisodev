import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

export type SpenInsertionState = 'inserted' | 'detached' | 'unknown';

export type SpenConnectionState =
  | 'connected'
  | 'disconnected'
  | 'disconnectedByUnknownReason'
  | 'connectionFailed'
  | 'unsupportedDevice'
  | 'unknown';

export type SpenCanvasPoint = {
  x: number;
  y: number;
  pressure: number;
  tilt: number;
  hoverDistance: number;
  timestamp: number;
  action: 'down' | 'move' | 'up' | 'cancel';
  toolType: 'stylus' | 'eraser';
};

export type SpenCanvasViewProps = ViewProps & {
  inkColor?: string;
  minStrokeWidth?: number;
  maxStrokeWidth?: number;
  clearToken?: number;
  onDraw?: (point: SpenCanvasPoint) => void;
};

export type SpenEventPayload = {
  name: string;
  timestamp: number;
  action?: string;
  buttonState?: number;
  connectionState?: SpenConnectionState;
  insertionState?: SpenInsertionState;
};

export type ReactNativeSpenLibrary = {
  SPen: {
    isSupported: () => Promise<boolean>;
    getPenInsertionState: () => Promise<SpenInsertionState>;
    addPenInsertionStateListener: (listener: (state: SpenInsertionState) => void) => () => void;
    addConnectionStateListener: (listener: (state: SpenConnectionState) => void) => () => void;
    addListener: (listener: (event: SpenEventPayload) => void) => () => void;
  };
  SpenCanvas: ComponentType<SpenCanvasViewProps>;
};
