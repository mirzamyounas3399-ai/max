
export interface Transcription {
  id: string;
  type: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

export enum DeviceAction {
  OPEN_YOUTUBE = 'OPEN_YOUTUBE',
  OPEN_CHROME = 'OPEN_CHROME',
  SHUTDOWN = 'SHUTDOWN',
  RESTART = 'RESTART',
  OPEN_GENERIC = 'OPEN_GENERIC'
}

export interface SystemStatus {
  isActive: boolean;
  isThinking: boolean;
  isSpeaking: boolean;
  lastAction?: string;
}
