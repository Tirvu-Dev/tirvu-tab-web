/**
 * Carimbo da foto e do vídeo do checklist (services/CarimboMidia.ts): a configuração que vem
 * do cadastro do checklist e as linhas da faixa, na ORDEM FIXA do contrato comum (ADM, app e
 * Tab, 09/11/2026).
 */
const { criarPlacar } = require("./comum");

module.exports = function suite({ Carimbo: C }) {
  const { chk, fechar } = criarPlacar("Carimbo de foto/vídeo: configuração e linhas");
  if (!C) {
    chk("CarimboMidia.ts transpilado", "não", "sim");
    return fechar();
  }

  const padrao = C.configCarimbo({});
  chk("sem configuração: ligado nos dois, 4 linhas, rodapé",
    JSON.stringify(padrao),
    JSON.stringify({ foto: true, video: true, campos: ["DATAHORA", "EXECUTOR", "COORDENADAS", "POSTO"], texto: "", posicao: "INFERIOR" }));
  chk("só 'N' desliga", JSON.stringify([C.configCarimbo({ carimboFoto: false, carimboVideo: "N" }).foto,
    C.configCarimbo({ carimboFoto: false, carimboVideo: "N" }).video, C.configCarimbo({ carimboVideo: "S" }).video]),
    "[false,false,true]");
  chk("campos fora de ordem saem na ordem do contrato e chave desconhecida some",
    C.configCarimbo({ carimbo: { campos: ["CHECKLIST", "XPTO", "datahora"] } }).campos.join(","), "DATAHORA,CHECKLIST");
  chk("'-' (tudo desmarcado no ADM) = nenhuma linha de dado",
    C.configCarimbo({ carimbo: { campos: ["-"] } }).campos.length, 0);
  chk("forma do TirvuAdm (carimboCampos CSV, carimboPosicao 'S')",
    JSON.stringify(C.configCarimbo({ carimboCampos: "POSTO,EXECUTOR", carimboPosicao: "S", carimboTexto: " X " })),
    JSON.stringify({ foto: true, video: true, campos: ["EXECUTOR", "POSTO"], texto: "X", posicao: "SUPERIOR" }));

  const quando = new Date(2026, 10, 9, 8, 5, 3);
  const dados = { quando, nome: "Qa Teste Poc", matricula: "1234", latitude: "-15.7833271", longitude: -47.8992334,
    posto: "Sede", checklist: "Inspeção" };
  const tudo = C.linhasCarimbo(
    { campos: ["DATAHORA", "EXECUTOR", "COORDENADAS", "POSTO", "CHECKLIST"], texto: "PREFEITURA · CONTRATO 12/2026" }, dados);
  chk("ordem fixa: texto, data/hora, executor, GPS, posto, checklist",
    JSON.stringify(tudo.linhas),
    JSON.stringify(["PREFEITURA · CONTRATO 12/2026", "09/11/2026 08:05:03", "QA TESTE POC · RE 1234",
      "Lat -15.783327, Long -47.899233", "POSTO: SEDE", "CHECKLIST: INSPEÇÃO"]));
  chk("índice do relógio (a linha que anda no vídeo) = 1 com texto fixo", tudo.relogio, 1);
  chk("sem texto, o relógio é a linha 0", C.linhasCarimbo(C.configCarimbo({}), dados).relogio, 0);
  chk("sem DATAHORA, sem relógio", C.linhasCarimbo({ campos: ["POSTO"], texto: "" }, dados).relogio, -1);
  chk("GPS 0,0 = indisponível", C.coordenadaCarimbo(0, 0), "GPS indisponível");
  chk("GPS ausente = indisponível", C.coordenadaCarimbo(null, undefined), "GPS indisponível");
  chk("sem RE: só o nome", C.linhasCarimbo({ campos: ["EXECUTOR"], texto: "" }, { quando, nome: "ana" }).linhas[0], "ANA");
  chk("sem posto: a linha some", C.linhasCarimbo({ campos: ["POSTO"], texto: "" }, { quando, posto: " " }).linhas.length, 0);
  chk("duração 75 s", C.formatarDuracao(75), "01:15");

  return fechar();
};
