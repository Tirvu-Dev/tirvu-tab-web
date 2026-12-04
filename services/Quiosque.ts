import TirvuQuiosque from "@/modules/tirvu-quiosque";
import type { EstadoNativoQuiosque } from "@/modules/tirvu-quiosque/tipos";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { TC } from "@/utils/i18n";

/**
 * ── Modo quiosque ───────────────────────────────────────────────────────────
 *
 * O coletor como tela principal do tablet, e a tela que "apaga" quando ninguém
 * usa e acende com um toque. A mecânica (e por que ela é assim) está em
 * modules/tirvu-quiosque/android/.../Quiosque.kt; o passo a passo de campo, em
 * docs/modo-quiosque.md.
 *
 * Liga POR APARELHO, no Acesso restrito. Não é padrão da frota de propósito: a
 * mesma atualização que traz o quiosque não pode fazer todo tablet já instalado
 * começar a apagar a tela ou perguntar qual é a tela inicial.
 */

export type EstadoQuiosque = EstadoNativoQuiosque & {
  /** Android com o módulo nativo no build. Fora disso nada aqui faz efeito. */
  suportado: boolean;
};

const INDISPONIVEL: EstadoQuiosque = {
  suportado: false,
  ativo: false,
  proprietario: false,
  travado: false,
  telaInicial: false,
  tempoTelaMs: 0,
};

function ler(): EstadoQuiosque {
  if (!TirvuQuiosque) return INDISPONIVEL;
  try {
    return { suportado: true, ...TirvuQuiosque.estado() };
  } catch (e) {
    console.warn("[Quiosque] estado indisponível:", e);
    return INDISPONIVEL;
  }
}

let atual = ler();
const ouvintes = new Set<(estado: EstadoQuiosque) => void>();

function publicar(novo: EstadoQuiosque): EstadoQuiosque {
  atual = novo;
  ouvintes.forEach((ouvinte) => ouvinte(novo));
  return novo;
}

function modulo() {
  if (!TirvuQuiosque) {
    throw new Error(TC("Modo quiosque indisponível neste aparelho."));
  }
  return TirvuQuiosque;
}

export const Quiosque = {
  get estado(): EstadoQuiosque {
    return atual;
  },

  /** Relê do nativo. O estado muda por fora (adb, configurações do Android). */
  atualizar: (): EstadoQuiosque => publicar(ler()),

  ativar: async (): Promise<EstadoQuiosque> => {
    await modulo().ativar();
    return Quiosque.atualizar();
  },

  desativar: async (): Promise<EstadoQuiosque> => {
    await modulo().desativar();
    return Quiosque.atualizar();
  },

  liberarAparelho: async (): Promise<EstadoQuiosque> => {
    await modulo().liberarAparelho();
    return Quiosque.atualizar();
  },

  /** Abre a escolha da tela inicial. O resultado chega pela volta ao app. */
  pedirTelaInicial: (viaConfiguracoes = false): Promise<void> =>
    modulo().pedirTelaInicial(viaConfiguracoes),

  /** Best-effort: escurecer a tela nunca pode derrubar o coletor. */
  descansar: (dormindo: boolean): void => {
    TirvuQuiosque?.descansar(dormindo).catch(() => {});
  },

  assinar: (ouvinte: (estado: EstadoQuiosque) => void): (() => void) => {
    ouvintes.add(ouvinte);
    return () => {
      ouvintes.delete(ouvinte);
    };
  },
};

/**
 * Estado do quiosque, sempre fresco.
 *
 * Relê na volta do background porque as mudanças que importam acontecem FORA do
 * app: a escolha da tela inicial é um diálogo/tela do sistema, e o device owner é
 * aplicado por `adb` com o app aberto.
 */
export function useQuiosque(): EstadoQuiosque {
  const [estado, setEstado] = useState(atual);

  useEffect(() => {
    const sair = Quiosque.assinar(setEstado);
    setEstado(Quiosque.atualizar());
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") Quiosque.atualizar();
    });
    return () => {
      sair();
      sub.remove();
    };
  }, []);

  return estado;
}
