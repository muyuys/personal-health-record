// 四处 AI 功能共用的云端 LLM 状态：登录态 + 模型列表 + 当前模型。
// 在应用启动时调用一次 handleCallback() 兑换登录回调；这里只做轻量读取。
import { useCallback, useEffect, useState } from 'react';
import {
  isSignedIn, listModels, signIn, modelLabel,
  type PublicLLMModel,
} from './cloudLlm';

const LS_MODEL = 'health-cloud-model';

export interface CloudLlmState {
  ready: boolean;
  signedIn: boolean;
  models: PublicLLMModel[];
  model: string;
  setModel: (id: string) => void;
  doSignIn: () => Promise<void>;
  refresh: () => Promise<void>;
}

export function useCloudLlm(): CloudLlmState {
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [models, setModels] = useState<PublicLLMModel[]>([]);
  const [model, setModelState] = useState(() => localStorage.getItem(LS_MODEL) || '');

  const refresh = useCallback(async () => {
    const ok = await isSignedIn();
    setSignedIn(ok);
    if (ok) {
      try {
        const list = await listModels();
        setModels(list);
        setModelState((cur) => {
          const valid = list.find((m) => m.id === cur);
          if (valid) return cur;
          const def = list.find((m) => m.isDefault) || list[0];
          return def ? def.id : cur;
        });
      } catch {
        setModels([]);
      }
    } else {
      setModels([]);
    }
    setReady(true);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const setModel = (id: string) => { setModelState(id); localStorage.setItem(LS_MODEL, id); };
  const doSignIn = async () => { await signIn(); };
  return { ready, signedIn, models, model, setModel, doSignIn, refresh };
}

export { modelLabel };
