import { startOllamaLogin, pollOllamaLogin } from "../api/client.js";
import { DeviceSignInPanel, useDeviceSignIn, type DeviceFlow, type DeviceSignInState, type OnConnected } from "./DeviceSignIn.js";

/** Ollama account sign-in, on the shared DeviceSignIn flow: no code to type,
 *  the page on ollama.com asks to connect "vonzio". */

const OLLAMA_FLOW: DeviceFlow = {
  start: async () => {
    const s = await startOllamaLogin();
    return { ...s, poll: () => pollOllamaLogin({ auth_id: s.auth_id }) };
  },
};

export function useOllamaSignIn(onConnected?: OnConnected): DeviceSignInState {
  return useDeviceSignIn(OLLAMA_FLOW, onConnected);
}

export function OllamaSignInPanel({ state }: { state: DeviceSignInState }) {
  return <DeviceSignInPanel state={state} provider="Ollama" connected="Your Ollama account is ready to use." />;
}
