
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { SYSTEM_INSTRUCTION, DEVICE_CONTROL_DECLARATION } from './constants';
import { Transcription, SystemStatus } from './types';
import { decode, createPcmBlob, decodeAudioData } from './utils/audio';
import VoiceVisualizer from './components/VoiceVisualizer';

const App: React.FC = () => {
  const [status, setStatus] = useState<SystemStatus>({
    isActive: false,
    isThinking: false,
    isSpeaking: false,
  });
  const [transcriptions, setTranscriptions] = useState<Transcription[]>([]);
  const [showShutdown, setShowShutdown] = useState(false);
  const [pendingShutdown, setPendingShutdown] = useState(false);
  const [groundingUrls, setGroundingUrls] = useState<{title: string, uri: string}[]>([]);
  const [shortcuts, setShortcuts] = useState<Record<string, string>>(() => {
    const saved = localStorage.getItem('max_shortcuts');
    return saved ? JSON.parse(saved) : {};
  });

  const sessionRef = useRef<any>(null);
  const audioContextInRef = useRef<AudioContext | null>(null);
  const audioContextOutRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const transcriptionBufferRef = useRef({ user: '', assistant: '' });

  useEffect(() => {
    localStorage.setItem('max_shortcuts', JSON.stringify(shortcuts));
  }, [shortcuts]);

  const executeShutdown = () => {
    setPendingShutdown(false);
    setShowShutdown(true);
    setTimeout(() => setShowShutdown(false), 5000);
  };

  const handleDeviceAction = useCallback((args: any) => {
    const { action, url, shortcutKey } = args;
    setStatus(prev => ({ ...prev, lastAction: `EXEC: ${action.toUpperCase()} ${shortcutKey || ''}` }));
    
    switch (action) {
      case 'open_website':
        if (url) {
          const targetUrl = url.startsWith('http') ? url : `https://${url}`;
          window.open(targetUrl, '_blank');
        }
        break;
      case 'set_shortcut':
        if (shortcutKey && url) {
          const targetUrl = url.startsWith('http') ? url : `https://${url}`;
          setShortcuts(prev => ({ ...prev, [shortcutKey]: targetUrl }));
        }
        break;
      case 'open_shortcut':
        if (shortcutKey) {
          const targetUrl = shortcuts[shortcutKey];
          if (targetUrl) {
            window.open(targetUrl, '_blank');
          }
        }
        break;
      case 'shutdown':
        setPendingShutdown(true);
        break;
      case 'restart':
        window.location.reload();
        break;
    }
  }, [shortcuts]);

  const startSession = async () => {
    try {
      if (!process.env.API_KEY) {
        alert("ACCESS_DENIED: API KEY MISSING");
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      audioContextInRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      audioContextOutRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        callbacks: {
          onopen: () => {
            setStatus(prev => ({ ...prev, isActive: true }));
            const source = audioContextInRef.current!.createMediaStreamSource(stream);
            const scriptProcessor = audioContextInRef.current!.createScriptProcessor(4096, 1, 1);
            
            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createPcmBlob(inputData);
              sessionPromise.then(session => {
                session.sendRealtimeInput({ media: pcmBlob });
              });
            };
            
            source.connect(scriptProcessor);
            scriptProcessor.connect(audioContextInRef.current!.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audioData && audioContextOutRef.current) {
              setStatus(prev => ({ ...prev, isSpeaking: true }));
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, audioContextOutRef.current.currentTime);
              const audioBuffer = await decodeAudioData(decode(audioData), audioContextOutRef.current, 24000, 1);
              const source = audioContextOutRef.current.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(audioContextOutRef.current.destination);
              source.onended = () => {
                activeSourcesRef.current.delete(source);
                if (activeSourcesRef.current.size === 0) setStatus(prev => ({ ...prev, isSpeaking: false }));
              };
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              activeSourcesRef.current.add(source);
            }

            if (message.serverContent?.interrupted) {
              activeSourcesRef.current.forEach(s => s.stop());
              activeSourcesRef.current.clear();
              nextStartTimeRef.current = 0;
              setStatus(prev => ({ ...prev, isSpeaking: false }));
            }

            if (message.serverContent?.inputTranscription) {
              transcriptionBufferRef.current.user += message.serverContent.inputTranscription.text;
            }
            if (message.serverContent?.outputTranscription) {
              transcriptionBufferRef.current.assistant += message.serverContent.outputTranscription.text;
            }
            if (message.serverContent?.turnComplete) {
              const userText = transcriptionBufferRef.current.user;
              const assistantText = transcriptionBufferRef.current.assistant;
              if (userText) {
                setTranscriptions(prev => [{ id: Date.now().toString() + '-u', type: 'user', text: userText, timestamp: Date.now() }, ...prev]);
              }
              if (assistantText) {
                setTranscriptions(prev => [{ id: Date.now().toString() + '-a', type: 'assistant', text: assistantText, timestamp: Date.now() }, ...prev]);
              }
              transcriptionBufferRef.current = { user: '', assistant: '' };
            }

            if (message.toolCall) {
              for (const fc of message.toolCall.functionCalls) {
                if (fc.name === 'deviceControl') {
                  handleDeviceAction(fc.args);
                  sessionPromise.then(s => s.sendToolResponse({
                    functionResponses: { id: fc.id, name: fc.name, response: { status: 'success' } }
                  }));
                }
              }
            }
          },
          onerror: (e) => console.error("ERR:", e),
          onclose: () => setStatus(prev => ({ ...prev, isActive: false })),
        },
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: SYSTEM_INSTRUCTION,
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } }
          },
          tools: [{ functionDeclarations: [DEVICE_CONTROL_DECLARATION] }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        }
      });

      sessionRef.current = await sessionPromise;
    } catch (err) {
      console.error("FAIL:", err);
    }
  };

  const stopSession = () => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    if (audioContextInRef.current) audioContextInRef.current.close();
    if (audioContextOutRef.current) audioContextOutRef.current.close();
    setStatus({ isActive: false, isThinking: false, isSpeaking: false });
  };

  const removeShortcut = (key: string) => {
    setShortcuts(prev => {
      const updated = { ...prev };
      delete updated[key];
      return updated;
    });
  };

  return (
    <div className="relative min-h-screen w-full flex flex-col bg-slate-950 text-cyan-400 overflow-hidden grid-bg">
      {/* HUD Corners */}
      <div className="absolute inset-4 border border-cyan-500/5 pointer-events-none z-0"></div>
      <div className="absolute top-4 left-4 w-12 h-12 border-t border-l border-cyan-500/30 pointer-events-none z-0"></div>
      <div className="absolute top-4 right-4 w-12 h-12 border-t border-r border-cyan-500/30 pointer-events-none z-0"></div>
      <div className="absolute bottom-4 left-4 w-12 h-12 border-b border-l border-cyan-500/30 pointer-events-none z-0"></div>
      <div className="absolute bottom-4 right-4 w-12 h-12 border-b border-r border-cyan-500/30 pointer-events-none z-0"></div>

      {pendingShutdown && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-md p-4">
          <div className="bg-slate-950 border-2 border-red-500/40 p-8 rounded-none max-w-sm w-full shadow-[0_0_30px_rgba(239,68,68,0.2)] animate-in zoom-in-95 duration-200 text-center">
            <h2 className="text-sm font-bold text-red-500 orbitron mb-4 uppercase tracking-widest">Override Required</h2>
            <p className="text-slate-400 mb-6 font-mono text-[10px] uppercase">Manual confirmation to terminate link.</p>
            <div className="flex gap-4">
              <button onClick={() => setPendingShutdown(false)} className="flex-1 py-2 border border-slate-700 font-bold orbitron text-[10px] uppercase hover:bg-slate-800">Abort</button>
              <button onClick={executeShutdown} className="flex-1 py-2 bg-red-900/40 border border-red-500/50 font-bold orbitron text-[10px] uppercase text-red-400 hover:bg-red-900/60">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showShutdown && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black">
          <h1 className="text-2xl font-black orbitron tracking-[1em] text-cyan-500/80 animate-pulse uppercase">Terminating</h1>
        </div>
      )}

      <main className="flex-1 flex flex-col md:flex-row relative z-10 h-full">
        {/* Left HUD: Narrow and Transparent */}
        <div className="w-full md:w-56 p-4 flex flex-col border-r border-cyan-500/5 backdrop-blur-sm bg-black/10 overflow-y-auto no-scrollbar">
          <div className="mb-8">
            <div className="flex items-center gap-2 mb-1">
              <div className="w-2 h-2 bg-cyan-500 rounded-full shadow-[0_0_8px_#00f2ff]"></div>
              <h1 className="orbitron font-black text-lg tracking-tighter text-cyan-500">MAX</h1>
            </div>
            <p className="text-[8px] font-mono text-cyan-500/40 uppercase tracking-widest">ID_1.5.0</p>
          </div>

          <div className="flex-1 space-y-8">
            <section>
              <h3 className="text-[8px] orbitron font-bold text-cyan-500/30 uppercase mb-3 tracking-widest">Shortcuts</h3>
              <div className="space-y-1.5">
                {Object.entries(shortcuts).length === 0 ? (
                  <div className="text-[8px] font-mono opacity-20">NULL_SET</div>
                ) : (
                  Object.entries(shortcuts).map(([key]) => (
                    <div key={key} className="flex items-center justify-between p-1.5 border border-cyan-500/10 bg-cyan-500/5 group">
                      <span className="text-[10px] font-bold orbitron">{key}</span>
                      <button onClick={() => removeShortcut(key)} className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-red-400">
                        <svg className="w-2 h-2" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6" /></svg>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section>
              <h3 className="text-[8px] orbitron font-bold text-cyan-500/30 uppercase mb-3 tracking-widest">Status</h3>
              <div className="grid grid-cols-1 gap-1.5">
                {[
                  { label: 'AUDIO', val: 'LIVE' },
                  { label: 'NEURAL', val: status.isActive ? 'ACTIVE' : 'IDLE' },
                ].map((s) => (
                  <div key={s.label} className="p-1.5 border border-cyan-500/10 bg-cyan-500/5">
                    <div className="text-[7px] opacity-40 font-mono">{s.label}</div>
                    <div className="text-[9px] font-bold orbitron">{s.val}</div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="mt-4">
            {!status.isActive ? (
              <button onClick={startSession} className="w-full py-2 bg-cyan-500/5 hover:bg-cyan-500/10 border border-cyan-500/20 orbitron text-[9px] font-black tracking-widest text-cyan-400 transition-all uppercase">Initialize</button>
            ) : (
              <button onClick={stopSession} className="w-full py-2 bg-red-500/5 hover:bg-red-500/10 border border-red-500/20 orbitron text-[9px] font-black tracking-widest text-red-400 transition-all uppercase">Terminate</button>
            )}
          </div>
        </div>

        {/* Center: Maximum breathing room for the Hologram */}
        <div className="flex-1 flex flex-col items-center justify-center relative bg-black/5 p-4">
          <div className="absolute top-6 text-center">
            <p className="text-[8px] orbitron tracking-[0.5em] text-cyan-500/20 mb-1 uppercase">Visualizer_Link</p>
            <div className="h-[1px] w-20 bg-cyan-500/10 mx-auto"></div>
          </div>
          
          <div className="w-full flex justify-center items-center scale-75 md:scale-90 lg:scale-100 transition-all duration-700">
            <VoiceVisualizer isSpeaking={status.isSpeaking} isThinking={status.isThinking} />
          </div>
          
          <div className="absolute bottom-8 w-full max-w-sm px-4">
            <div className="text-center font-mono text-[9px] text-cyan-500/40 tracking-widest uppercase truncate">
              {status.lastAction || 'System_Online'}
            </div>
          </div>
        </div>

        {/* Right HUD: Reduced Data Stream */}
        <div className="w-full md:w-56 p-4 flex flex-col border-l border-cyan-500/5 backdrop-blur-sm bg-black/10 overflow-hidden">
          <h3 className="text-[8px] orbitron font-bold text-cyan-500/30 uppercase mb-3 tracking-widest">Stream</h3>
          <div className="flex-1 overflow-y-auto no-scrollbar space-y-3">
            {transcriptions.length === 0 ? (
              <div className="flex items-center justify-center h-full opacity-10 italic font-mono text-[8px] uppercase tracking-tighter">Standby...</div>
            ) : (
              transcriptions.map((t) => (
                <div key={t.id} className={`flex flex-col ${t.type === 'user' ? 'items-end' : 'items-start'}`}>
                  <div className={`text-[6px] font-mono opacity-30 mb-0.5 uppercase`}>{t.type === 'user' ? 'Uplink' : 'Response'}</div>
                  <div className={`p-2 text-[9px] font-mono border leading-tight ${
                    t.type === 'user' ? 'border-blue-500/10 bg-blue-500/5 text-blue-200' : 'border-cyan-500/10 bg-cyan-500/5 text-cyan-100'
                  }`}>
                    {t.text}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </main>

      <div className="fixed bottom-2 right-4 text-[7px] font-mono text-cyan-500/20 flex gap-3 z-50">
        <div>LATENCY: 1s</div>
        <div>MEM: 4.2GB</div>
      </div>
    </div>
  );
};

export default App;
