/**
 * Rota `POST /api/Login/ValidarUsuario` — login do usuário do TirvuAdm no coletor.
 *
 * Wiring (uma linha no app/servidor do t-credentials):
 *
 *     const loginAdmin = require("./login/loginAdminRoute");
 *     app.use("/api/Login", loginAdmin);
 *
 * O caminho final tem que ficar `/api/Login/ValidarUsuario` — é o que o app chama
 * (`services/Api.tsx → Api.admin.login`). Se preferir outro nome, é uma linha lá
 * também.
 */

const express = require("express");
const { validarUsuarioAdm } = require("./loginAdminRepository");

const router = express.Router();

/**
 * Espera progressiva por IP, em memória.
 *
 * Não substitui um rate limit de verdade na borda, mas fecha o buraco mais óbvio:
 * o app já trava tentativas do seu lado, e isso protege só quem passa pelo app.
 * A API está aberta a quem chamar direto, e do outro lado tem um formulário de
 * login num tablet de parede.
 *
 * Em memória por escolha: some no restart e não vale entre instâncias. Se o
 * serviço rodar replicado, trocar por Redis. Ainda assim, com isto aqui a força
 * bruta sai de "milhares por minuto" para "algumas por minuto".
 */
const TENTATIVAS = new Map();
const LIMITE_TENTATIVAS = 5;
const JANELA_MS = 15 * 60 * 1000;
const ESPERA_BASE_MS = 2000;
const ESPERA_MAX_MS = 5 * 60 * 1000;

function chaveDe(req) {
  return String(
    req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "sem-ip",
  )
    .split(",")[0]
    .trim();
}

function esperaRestante(chave) {
  const reg = TENTATIVAS.get(chave);
  if (!reg) return 0;
  if (Date.now() - reg.ultima > JANELA_MS) {
    TENTATIVAS.delete(chave);
    return 0;
  }
  return Math.max(0, reg.bloqueadoAte - Date.now());
}

function registrarFalha(chave) {
  const reg = TENTATIVAS.get(chave) ?? { erros: 0, ultima: 0, bloqueadoAte: 0 };
  reg.erros += 1;
  reg.ultima = Date.now();
  if (reg.erros >= LIMITE_TENTATIVAS) {
    const fator = 2 ** (reg.erros - LIMITE_TENTATIVAS);
    reg.bloqueadoAte = Date.now() + Math.min(ESPERA_BASE_MS * fator, ESPERA_MAX_MS);
  }
  TENTATIVAS.set(chave, reg);
}

router.post("/ValidarUsuario", async (req, res) => {
  try {
    const hash = String(req.headers["hash"] ?? "").trim();
    const { email, senha } = req.body ?? {};

    if (!hash) {
      return res.status(400).json({ mensagem: "Hash não informado" });
    }
    if (!email || !senha) {
      return res.status(400).json({ mensagem: "E-mail e senha são obrigatórios" });
    }

    const chave = chaveDe(req);
    const espera = esperaRestante(chave);
    if (espera > 0) {
      return res.status(429).json({
        mensagem: `Muitas tentativas. Tente de novo em ${Math.ceil(espera / 1000)}s.`,
      });
    }

    const usuario = await validarUsuarioAdm(hash, email, senha);

    if (!usuario) {
      registrarFalha(chave);
      // MESMA resposta para e-mail inexistente e senha errada. Mensagens
      // diferentes transformariam o endpoint num oráculo de "esse e-mail existe
      // nesta empresa".
      return res.status(401).json({ mensagem: "E-mail ou senha inválidos" });
    }

    TENTATIVAS.delete(chave);
    return res.status(200).json(usuario);
  } catch (e) {
    console.error("[Login/ValidarUsuario] erro:", e);
    // Detalhe do erro NÃO volta ao cliente: numa falha de SQL a mensagem entrega
    // nome de coluna e estrutura de tabela.
    return res.status(500).json({ mensagem: "Erro ao validar o usuário" });
  }
});

module.exports = router;
