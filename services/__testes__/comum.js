/** Utilidades das suítes de regra de ponto. Nada aqui conhece a regra — só monta dados. */

const DIAS = [
  "domingo",
  "segunda_feira",
  "terca_feira",
  "quarta_feira",
  "quinta_feira",
  "sexta_feira",
  "sabado",
];

const RealDate = Date;

/** "YYYY-MM-DD[ HH:mm[:ss]]" → Date local. */
const data = (s) => {
  const m = String(s).match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (!m) throw new Error(`data inválida no cenário: ${s}`);
  return new RealDate(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
};

const diaDe = (s) => DIAS[data(s).getDay()];

/** Uma batida conhecida (do servidor ou local). */
const batida = (data_log, id_rh_ponto_tipo, data_competencia) => ({
  data_log,
  data_competencia,
  id_rh_ponto_tipo,
});

/** Uma pessoa apta a bater, salvo o que for sobrescrito. */
const pessoa = (over = {}) => ({
  id_adm_colaborador: 1,
  id_adm_cliente: 1,
  ativo_inativo: "A",
  registra_ponto: "S",
  data_demissao: "",
  id_jornada: 1,
  lancamentos: [],
  ...over,
});

/** Jornada com os `dias` marcados e os `horas` em hora_<dia>1..N. */
const jornada = (dias, horas, extra = {}) => {
  const j = {};
  for (const dia of dias) {
    j[dia] = "S";
    horas.forEach((h, i) => {
      j[`hora_${dia}${i + 1}`] = h;
    });
  }
  return { ...j, ...extra };
};

/**
 * Congela `new Date()` / `Date.now()` no instante dado enquanto roda `fn`.
 * Só a suíte de paridade precisa disto: o app lê o relógio direto, o coletor recebe
 * o instante por parâmetro — que é justamente a diferença deliberada entre os dois.
 */
const comRelogioEm = (instante, fn) => {
  const fixo = data(instante).getTime();
  class FakeDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [fixo]));
    }
    static now() {
      return fixo;
    }
  }
  global.Date = FakeDate;
  try {
    return fn();
  } finally {
    global.Date = RealDate;
  }
};

/** Contador de verificações de uma suíte. */
const criarPlacar = (titulo) => {
  console.log(`\n═══ ${titulo} ═══`);
  const estado = { total: 0, falhas: 0 };
  return {
    estado,
    /** Compara por string — basta para competência, tipo e motivo de recusa. */
    chk(nome, obtido, esperado) {
      estado.total++;
      const ok = String(obtido) === String(esperado);
      if (!ok) estado.falhas++;
      console.log(`  ${ok ? "ok  " : "FALHA"} ${nome}`);
      if (!ok) console.log(`        esperado: ${esperado}\n        obtido:   ${obtido}`);
    },
    info(msg) {
      console.log(`  ·    ${msg}`);
    },
    fechar() {
      console.log(
        `  ── ${estado.total - estado.falhas}/${estado.total} verificações`,
      );
      return estado.falhas;
    },
  };
};

module.exports = { DIAS, data, diaDe, batida, pessoa, jornada, comRelogioEm, criarPlacar };
