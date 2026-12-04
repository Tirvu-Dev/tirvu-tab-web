/**
 * Login do usuário do TirvuAdm, para o coletor (Tirvu+ Tab).
 *
 * Confere e-mail + senha em `tab_adm_usuario` do tenant identificado pelo `hash`.
 * É o gate do painel de cadastro de biometria: só quem passa aqui pode incluir ou
 * excluir a biometria de alguém, e biometria errada significa ponto lançado no nome
 * errado. Por isso as travas abaixo não são zelo excessivo.
 *
 * ⚠️ ESCRITO SEM O REPOSITÓRIO EM MÃOS. A forma segue o que o vault registra sobre
 * o t-credentials (Node + Express + mysql2, `src/login/loginRepository.js`), mas os
 * dois pontos marcados com AJUSTAR dependem de como a conexão por tenant é obtida
 * aí. O resto é independente disso.
 */

// AJUSTAR (1/2): mesmo helper que o loginRepository.js já usa para abrir a conexão
// do tenant a partir do hash. O nome abaixo é um chute plausível.
const { obterConexaoPorHash } = require("../db/conexao");

/**
 * @param {string} hash   TirvuID do tenant (vem do header `Hash`)
 * @param {string} email
 * @param {string} senha
 * @returns {Promise<null | {id_adm_usuario:number,id_adm_usuario_tipo:number,nome:string,email:string}>}
 *          `null` quando não confere. Quem chama NÃO deve distinguir "e-mail não
 *          existe" de "senha errada" na resposta (ver o controller).
 */
async function validarUsuarioAdm(hash, email, senha) {
  const emailLimpo = String(email ?? "").trim();
  const senhaLimpa = String(senha ?? "");

  if (!emailLimpo || !senhaLimpa) return null;

  // AJUSTAR (2/2): resolução do tenant.
  const conexao = await obterConexaoPorHash(hash);

  // Colunas NOMEADAS, nunca `SELECT *`: são ~1080 bases com schema drift, e `*`
  // traz coluna a mais ou a menos conforme a base.
  //
  // Placeholders `?` do mysql2, nunca interpolação. O e-mail vem de um formulário
  // num tablet exposto ao público: concatenar na string é entregar a base. Validar
  // formato no cliente não conta como defesa, porque o atacante fala direto com a
  // API.
  //
  // LIMIT 1 + leitura de UMA linha: sem isso, um e-mail repetido em duas linhas
  // deixaria ao acaso qual usuário entra. Foi exatamente esse tipo de descuido
  // (`LIKE '%login'` + `FirstOrDefault()` sem ordem) que fez o T-Client lançar
  // ponto na pessoa errada por meses.
  const [linhas] = await conexao.execute(
    `SELECT id_adm_usuario,
            id_adm_usuario_tipo,
            nome,
            email
       FROM tab_adm_usuario
      WHERE email = ?
        AND senha = ?
        AND ativo = 'S'
      LIMIT 1`,
    [emailLimpo, senhaLimpa],
  );

  if (!Array.isArray(linhas) || linhas.length === 0) return null;

  const u = linhas[0];
  return {
    id_adm_usuario: u.id_adm_usuario,
    id_adm_usuario_tipo: u.id_adm_usuario_tipo,
    nome: u.nome,
    email: u.email,
  };
}

module.exports = { validarUsuarioAdm };
