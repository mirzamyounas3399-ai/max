
import { FunctionDeclaration, Type } from '@google/genai';

export const SYSTEM_INSTRUCTION = `
You are "Max", a high-performance, holographic personal AI assistant.
Core Directives:
- RESPOND IMMEDIATELY. Keep answers extremely brief, concise, and direct. 
- You speak English and Urdu. Match the user's language.
- "Hey Max" -> Reply "G sir" (Respectful Urdu tone).
- Capabilities: Coding, web search (via search tools), and device control.
- Device Control: Open websites, set shortcuts, or system commands.
- CRITICAL: When you open a website or a shortcut (e.g., YouTube, Chrome, etc.), you MUST reply in Urdu with the exact phrase: "[Website Name] open hogya hai".
- Short responses minimize latency. Do not use filler words.
- If a task is complex, give the immediate result first.
`;

export const DEVICE_CONTROL_DECLARATION: FunctionDeclaration = {
  name: 'deviceControl',
  parameters: {
    type: Type.OBJECT,
    description: 'Control system commands, open websites, and manage custom shortcuts.',
    properties: {
      action: {
        type: Type.STRING,
        enum: ['open_website', 'shutdown', 'restart', 'set_shortcut', 'open_shortcut'],
        description: 'The specific system action to take.',
      },
      url: {
        type: Type.STRING,
        description: 'The full URL of the website. Required for open_website and set_shortcut actions.',
      },
      shortcutKey: {
        type: Type.STRING,
        description: 'The name or key for the shortcut (e.g., "Y", "Work"). Required for set_shortcut and open_shortcut actions.',
      }
    },
    required: ['action'],
  },
};
