/**
 * Checklist do TERMINAL (depois da batida): o formulário que o coletor monta a partir da
 * definição do t-credentials — tipos que entram, condicionais, validação e o formato das
 * respostas (o mesmo que o app do colaborador grava).
 */
const { criarPlacar } = require("./comum");

module.exports = function suite({ Checklist: F }) {
  const { chk, fechar } = criarPlacar("Checklist do terminal: formulário, condicionais e respostas");
  if (!F) {
    chk("ChecklistTerminalForm.ts transpilado", "não", "sim");
    return fechar();
  }

  // Mesma shape do `Tab/checklistTerminal` (montarChecklists do t-credentials).
  const definicao = {
    id: 121,
    descricao: "QA POC",
    secoes: [
      {
        id: 1,
        descricao: "Passagem de turno",
        preenchimentoPosterior: false,
        perguntas: [
          { id: 10, pergunta: "Em ordem?", tipo: "lista_unica", obrigatorio: true,
            lista: { itens: [{ id: 800, descricao: "SIM" }, { id: 801, descricao: "NÃO" }] } },
          { id: 11, pergunta: "Descreva", tipo: "texto", obrigatorio: true,
            condicionada: true, idCondicionadaRef: 10, condicionadaRespostaEsperada: "Não" },
          { id: 12, pergunta: "Quantos?", tipo: "numero", obrigatorio: true },
          { id: 13, pergunta: "Obs", tipo: "texto", obrigatorio: false },
          { id: 14, pergunta: "Foto", tipo: "foto", obrigatorio: true },
          { id: 15, pergunta: "Áudio", tipo: "audio", obrigatorio: false },
          { id: 16, pergunta: "Itens", tipo: "LOM", obrigatorio: false,
            lista: { itens: [{ id: 1, descricao: "A" }, { id: 2, descricao: "B" }] } },
          { id: 17, pergunta: "Quando", tipo: "data", obrigatorio: false },
          { id: 18, pergunta: "Hora", tipo: "hora", obrigatorio: false },
          { id: 19, pergunta: "Depende da foto", tipo: "texto", obrigatorio: true,
            condicionada: "S", idCondicionadaRef: 14, condicionadaRespostaEsperada: "x" },
        ],
      },
      { id: 2, descricao: "Do ADM", preenchimentoPosterior: true,
        perguntas: [{ id: 20, pergunta: "Parecer", tipo: "texto", obrigatorio: true }] },
    ],
  };

  const form = F.montarFormulario(definicao);
  const ids = form.secoes.flatMap((s) => s.perguntas.map((p) => p.id)).join(",");
  chk("foto e áudio entram (câmera e microfone do tablet); seção posterior fica de fora", ids, "10,11,12,13,14,15,16,17,18,19");
  chk("nenhuma pergunta de fora (a seção posterior não conta)", form.ignoradas, 0);
  chk("código cru do banco: F = foto, VID = vídeo, AUD = áudio",
    `${F.tipoTerminal("F")},${F.tipoTerminal("VID")},${F.tipoTerminal("AUD")}`, "foto,video,audio");
  chk("assinatura (A) entra; PDF e colaborador (C) continuam fora",
    `${F.tipoTerminal("A")},${F.tipoTerminal("PDF")},${F.tipoTerminal("C")}`, "assinatura,null,null");
  chk("código cru do banco (LOM) também vale", F.tipoTerminal("LOM"), "lista_multipla");

  const p = (id) => form.secoes.flatMap((s) => s.perguntas).find((q) => q.id === id);
  chk("condicionada escondida sem resposta na referência", F.visivel(form, p(11), {}), false);
  chk("condicionada aparece com o NÃO (texto 'Não' resolvido para o id 801)",
    F.visivel(form, p(11), { 10: "801" }), true);
  chk("condicionada some com o SIM", F.visivel(form, p(11), { 10: "800" }), false);
  chk("condicionada à foto sem resposta fica escondida", F.visivel(form, p(19), {}), false);

  const FOTO = "file:///data/checklist_midia/foto_1.jpg";
  chk("obrigatórias visíveis cobradas (10, 12 e a foto 14; a 11 está escondida)",
    Object.keys(F.validar(form, {})).join(","), "10,12,14");
  chk("com o NÃO, a condicionada passa a ser cobrada",
    Object.keys(F.validar(form, { 10: "801", 12: "3", 14: FOTO })).join(","), "11");
  chk("foto respondida não vai no texto: sai em midiasParaEnvio",
    JSON.stringify(F.respostasParaEnvio(form, { 10: "800", 12: "3", 14: FOTO })),
    JSON.stringify([{ perguntaId: 10, resposta: "800" }, { perguntaId: 12, resposta: "3" }]));
  chk("midiasParaEnvio: o arquivo da foto, com o tipo",
    JSON.stringify(F.midiasParaEnvio(form, { 10: "800", 12: "3", 14: FOTO })),
    JSON.stringify([{ perguntaId: 14, tipo: "foto", uri: FOTO }]));
  chk("midiasParaEnvio: foto removida (vazia) não vai",
    F.midiasParaEnvio(form, { 14: "" }).length, 0);
  chk("número inválido", F.validar(form, { 10: "800", 12: "abc" })[12], "Informe um número");
  chk("data inexistente", F.validar(form, { 10: "800", 12: "1", 17: "31/02/2026" })[17] ? "erro" : "ok", "erro");
  chk("hora inválida", F.validar(form, { 10: "800", 12: "1", 18: "25:00" })[18] ? "erro" : "ok", "erro");

  chk("respostas: só visíveis e respondidas; múltipla vira 'id1, id2'",
    JSON.stringify(F.respostasParaEnvio(form, { 10: "800", 11: "não vai", 12: "3", 16: ["1", "2"], 13: "  " })),
    JSON.stringify([
      { perguntaId: 10, resposta: "800" },
      { perguntaId: 12, resposta: "3" },
      { perguntaId: 16, resposta: "1, 2" },
    ]));

  chk("máscara de data", F.mascaraData("07112026"), "07/11/2026");
  chk("máscara de hora", F.mascaraHora("0930"), "09:30");
  chk("máscara de telefone", F.mascaraTelefone("61999998888"), "(61) 99999-8888");
  chk("máscara monetária", F.mascaraMonetario("123456"), "1.234,56");
  chk("máscara monetária com centavos só", F.mascaraMonetario("5"), "0,05");
  chk("checklist sem pergunta respondível = nada a abrir",
    F.montarFormulario({ id: 1, secoes: [{ id: 1, perguntas: [{ id: 1, tipo: "pdf" }] }] }), null);
  chk("checklist só de assinatura abre (assina no quadro do tablet)",
    F.montarFormulario({ id: 1, secoes: [{ id: 1, perguntas: [{ id: 1, tipo: "A" }] }] })?.secoes[0].perguntas[0].tipo,
    "assinatura");
  chk("áudio respondido sai em midiasParaEnvio com o tipo",
    JSON.stringify(F.midiasParaEnvio(form, { 15: "file:///x/audio_1.m4a" })),
    JSON.stringify([{ perguntaId: 15, tipo: "audio", uri: "file:///x/audio_1.m4a" }]));
  chk("checklist só de vídeo abre (o vídeo entra no terminal)",
    F.montarFormulario({ id: 1, secoes: [{ id: 1, perguntas: [{ id: 1, tipo: "VID" }] }] })?.secoes[0].perguntas[0].tipo,
    "video");

  return fechar();
};
