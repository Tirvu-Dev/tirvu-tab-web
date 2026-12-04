/**
 * Painéis laterais do DESKTOP largo (≥ 1500 px, mouse) — o espaço que sobraria vazio dos dois
 * lados do painel do app, no padrão do PainelLateralDesktop do app do colaborador web: a faixa
 * azul continua por cima, cartões brancos embaixo.
 *
 *  esquerda: marca, este coletor (código do TAB, empresa, versão) e "como registrar o ponto";
 *  direita:  conexão e envios pendentes (os mesmos números da Home), tela cheia.
 *
 * Uma raiz React à parte (fora da árvore do app): lê direto dos serviços — sessão no
 * AsyncStorage, fila no SyncService — sem depender de contexto. Não existe no celular/tablet
 * (nem é montada lá).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Asset } from "expo-asset";
import Constants from "expo-constants";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Environment } from "@/utils/Environment";
import { T } from "@/utils/i18n";

const CHAVE_SESSAO = "@tirvutab:session";
const INTERVALO_MS = 10_000;

type Sessao = {
  tab?: string | null;
  nome_razao?: string | null;
  apelido?: string | null;
  img_logo_horizontal_branco?: string | null;
  img_logo_horizontal?: string | null;
  img_logo?: string | null;
};

const logoTirvu = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return Asset.fromModule(require("@/assets/images/logo_tirvu_horizontal_branco.png")).uri;
  } catch {
    return null;
  }
})();

function useSessao(): Sessao | null {
  const [sessao, setSessao] = useState<Sessao | null>(null);
  useEffect(() => {
    let vivo = true;
    const ler = async () => {
      try {
        const bruto = await AsyncStorage.getItem(CHAVE_SESSAO);
        if (vivo) setSessao(bruto ? (JSON.parse(bruto) as Sessao) : null);
      } catch {
        /* sessão ilegível: o painel mostra só o que não depende dela */
      }
    };
    ler();
    const id = setInterval(ler, INTERVALO_MS);
    document.addEventListener("visibilitychange", ler);
    return () => {
      vivo = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", ler);
    };
  }, []);
  return sessao;
}

function useStatus() {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [pendentes, setPendentes] = useState<number | null>(null);
  useEffect(() => {
    let vivo = true;
    const ler = async () => {
      try {
        const { SyncService } = await import("@/services/Sync");
        const [n] = await Promise.all([SyncService.contarPendentes()]);
        if (!vivo) return;
        setPendentes(n);
        setOnline(navigator.onLine && SyncService.estaOnline());
      } catch {
        if (vivo) setOnline(navigator.onLine);
      }
    };
    ler();
    const id = setInterval(ler, INTERVALO_MS);
    window.addEventListener("online", ler);
    window.addEventListener("offline", ler);
    return () => {
      vivo = false;
      clearInterval(id);
      window.removeEventListener("online", ler);
      window.removeEventListener("offline", ler);
    };
  }, []);
  return { online, pendentes };
}

function useTelaCheia() {
  const [cheia, setCheia] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const aoMudar = () => setCheia(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", aoMudar);
    return () => document.removeEventListener("fullscreenchange", aoMudar);
  }, []);
  const alternar = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  return { cheia, alternar };
}

function Esquerda() {
  const sessao = useSessao();
  const versao = (Constants.expoConfig as any)?.version ?? "";
  const logoEmpresa = sessao?.img_logo_horizontal ?? sessao?.img_logo ?? null;
  const empresa = sessao?.apelido || sessao?.nome_razao || "";
  return (
    <aside className="tv-lateral tv-lateral--esquerda">
      <div className="tv-marca">
        {logoTirvu ? <img src={logoTirvu} alt="Tirvu" /> : null}
        <div className="tv-marca__titulo">TirvuTab</div>
        <div className="tv-marca__sub">{T("Coletor de ponto do posto")}</div>
      </div>

      {sessao?.tab ? (
        <section className="tv-cartao">
          <div className="tv-cartao__titulo">{T("Este coletor")}</div>
          {logoEmpresa ? (
            <img className="tv-empresa-logo" src={`${Environment.IMAGES_BASE}${logoEmpresa}`} alt="" />
          ) : null}
          <div className="tv-linha">
            <span>{T("Tirvu TAB")}</span>
            <strong>{sessao.tab}</strong>
          </div>
          {empresa ? (
            <div className="tv-linha">
              <span>{T("Empresa")}</span>
              <strong>{empresa}</strong>
            </div>
          ) : null}
          {versao ? (
            <div className="tv-linha">
              <span>{T("Versão")}</span>
              <strong>{versao}</strong>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="tv-cartao">
        <div className="tv-cartao__titulo">{T("Como registrar o ponto")}</div>
        <ol className="tv-passos">
          <li>
            <span className="tv-passo__n">1</span>
            <span>{T("Toque em Registrar ponto.")}</span>
          </li>
          <li>
            <span className="tv-passo__n">2</span>
            <span>{T("Olhe para a câmera, de frente e sem boné ou óculos escuros.")}</span>
          </li>
          <li>
            <span className="tv-passo__n">3</span>
            <span>{T("Confirme o ponto na tela, se ela perguntar.")}</span>
          </li>
        </ol>
      </section>
    </aside>
  );
}

function Direita() {
  const { online, pendentes } = useStatus();
  const { cheia, alternar } = useTelaCheia();
  return (
    <aside className="tv-lateral tv-lateral--direita">
      <div style={{ height: 64 }} />
      <section className="tv-cartao tv-cartao--escuro">
        <div className="tv-cartao__titulo">{T("Conexão")}</div>
        <div className="tv-status">
          <span className={`tv-status__ponto${online ? "" : " tv-status__ponto--off"}`} />
          <strong>{online ? T("Online") : T("Sem conexão")}</strong>
        </div>
        <div className="tv-legenda">
          {online
            ? T("As batidas sobem para o servidor na hora.")
            : T("As batidas ficam guardadas neste computador e sobem quando a internet voltar.")}
        </div>
      </section>

      <section className="tv-cartao">
        <div className="tv-cartao__titulo">{T("Envios pendentes")}</div>
        <div className="tv-numero">{pendentes == null ? "–" : pendentes}</div>
        <div className="tv-legenda">
          {pendentes ? T("Aguardando envio ao servidor.") : T("Tudo enviado.")}
        </div>
      </section>

      <section className="tv-cartao">
        <div className="tv-cartao__titulo">{T("Tela")}</div>
        <button type="button" className="tv-botao" onClick={alternar}>
          {cheia ? T("Sair da tela cheia") : T("Usar em tela cheia")}
        </button>
        <div className="tv-legenda">
          {T("Em tela cheia o coletor fica livre das barras do navegador.")}
        </div>
      </section>
    </aside>
  );
}

function Laterais() {
  return (
    <>
      <Esquerda />
      <Direita />
    </>
  );
}

export function montarPainelLateral(): void {
  if (document.getElementById("tv-laterais")) return;
  const raiz = document.createElement("div");
  raiz.id = "tv-laterais";
  document.body.appendChild(raiz);
  createRoot(raiz).render(<Laterais />);
}
