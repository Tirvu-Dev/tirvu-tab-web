import Api from "./Api";
import { T, TC } from "@/utils/i18n";

/**
 * ── Sessão administrativa (só para cadastrar biometria) ──────────────────────
 *
 * O coletor é um aparelho **exposto ao público**, ligado o dia inteiro. Por isso
 * esta sessão é deliberadamente frágil:
 *
 * - vive **só em memória** — nada de AsyncStorage. Fechar o app derruba;
 * - **expira sozinha** em {@link TTL_MS} de inatividade, e cada uso renova;
 * - o offcanvas **fecha** quando ela expira;
 * - tentativas erradas entram em **espera progressiva** no próprio aparelho.
 *
 * A espera local não é teatro: segundo a documentação do TirvuLogin, o servidor
 * ainda **não tem bloqueio por tentativas nem rate limit**, e as senhas estão em
 * texto puro no banco. Um tablet de parede com um formulário de login sem freio é
 * um oráculo de força bruta — a trava tem que existir de algum lado, e por
 * enquanto o único lado que controlamos é este.
 */

/** Inatividade que derruba a sessão administrativa. */
const TTL_MS = 5 * 60 * 1000;
/** A partir de quantos erros a espera começa a crescer. */
const ERROS_ATE_ESPERA = 3;
/** Espera base (dobra a cada erro além do limite, com teto). */
const ESPERA_BASE_MS = 5000;
const ESPERA_MAX_MS = 5 * 60 * 1000;

export type SessaoAdmin = {
  /** E-mail usado no login (é a chave em `tab_adm_usuario`). */
  usuario: string;
  nome: string;
  token: string | null;
  id_adm_usuario: string | null;
  id_adm_usuario_tipo: string | null;
};

let sessao: SessaoAdmin | null = null;
let expiraEm = 0;
let erros = 0;
let bloqueadoAte = 0;

const agora = () => Date.now();

const esperaAtual = (): number => {
  if (erros < ERROS_ATE_ESPERA) return 0;
  const fator = 2 ** (erros - ERROS_ATE_ESPERA);
  return Math.min(ESPERA_BASE_MS * fator, ESPERA_MAX_MS);
};

/** Primeiro campo não-vazio entre os nomes usuais de token na resposta. */
const extrairToken = (corpo: any): string | null => {
  if (!corpo) return null;
  if (typeof corpo === "string") return corpo.trim() || null;
  for (const chave of ["token", "jwt", "accessToken", "access_token"]) {
    const v = corpo?.[chave];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
};

export const AdminAuth = {
  /** Sessão viva? Consulta NÃO renova o TTL — só `tocar()` renova. */
  ativa: (): boolean => !!sessao && agora() < expiraEm,

  atual: (): SessaoAdmin | null => (AdminAuth.ativa() ? sessao : null),

  /** Renova o TTL. Chamar a cada ação real dentro do offcanvas. */
  tocar: (): void => {
    if (sessao) expiraEm = agora() + TTL_MS;
  },

  /** Milissegundos restantes (0 = expirada) — o offcanvas usa para fechar sozinho. */
  restante: (): number => (sessao ? Math.max(0, expiraEm - agora()) : 0),

  /** Espera restante por tentativas erradas, em ms (0 = pode tentar). */
  esperaRestante: (): number => Math.max(0, bloqueadoAte - agora()),

  entrar: async (
    usuario: string,
    senha: string,
    hash?: string | null,
  ): Promise<{ ok: boolean; erro?: string }> => {
    const espera = AdminAuth.esperaRestante();
    if (espera > 0) {
      const seg = Math.ceil(espera / 1000);
      return {
        ok: false,
        erro: T("Muitas tentativas. Aguarde {seg}s antes de tentar de novo.", { seg }),
      };
    }

    const login = usuario?.trim();
    if (!login || !senha) {
      return { ok: false, erro: T("Informe o e-mail e a senha.") };
    }

    const resposta = await Api.admin.login(login, senha, hash);

    if (!resposta.success) {
      // 404 = a rota ainda não existe no backend. Mensagem própria: "usuário ou
      // senha inválidos" mandaria o fiscal conferir a senha por meia hora à toa.
      const rotaAusente = (resposta.erros ?? []).some((e) =>
        String(e).includes("404"),
      );
      if (rotaAusente) {
        return {
          ok: false,
          erro:
            TC("O login administrativo ainda não está disponível no servidor. Fale com o time da Tirvu (falta a rota Login/ValidarUsuario)."),
        };
      }

      // Falha de TRANSPORTE não conta como tentativa errada: senão ficar sem
      // internet iria, sozinho, trancar o cadastro por 5 minutos.
      if ((resposta as any).offline !== true) {
        erros += 1;
        const nova = esperaAtual();
        if (nova > 0) bloqueadoAte = agora() + nova;
      }
      return {
        ok: false,
        erro: resposta.erros?.[0] ?? T("Usuário ou senha inválidos."),
      };
    }

    const corpo: any = resposta.done;
    const token = extrairToken(corpo);

    erros = 0;
    bloqueadoAte = 0;
    sessao = {
      usuario: login,
      nome: String(corpo?.nome ?? corpo?.usuario ?? login),
      token,
      id_adm_usuario:
        corpo?.id_adm_usuario != null ? String(corpo.id_adm_usuario) : null,
      id_adm_usuario_tipo:
        corpo?.id_adm_usuario_tipo != null
          ? String(corpo.id_adm_usuario_tipo)
          : null,
    };
    expiraEm = agora() + TTL_MS;

    return { ok: true };
  },

  sair: (): void => {
    sessao = null;
    expiraEm = 0;
  },
};
