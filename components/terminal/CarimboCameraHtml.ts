/**
 * ── Página da câmera com carimbo (WebView) ───────────────────────────────────
 *
 * A mesma técnica do app do colaborador (`components/checklist/CarimboFoto.tsx`: WebView
 * oculto com <canvas>), levada um passo adiante: aqui o WebView É a câmera. O quadro da
 * câmera (getUserMedia) é desenhado num <canvas> junto com a faixa do carimbo, e:
 *   - FOTO = o canvas daquele instante em JPEG 0,85 (lado maior até 1280 px);
 *   - VÍDEO = o próprio canvas gravado (captureStream + MediaRecorder) com o áudio do
 *     microfone: a faixa sai GRAVADA no arquivo e o relógio anda junto com o vídeo, cada
 *     quadro com a hora real dele.
 * O que aparece na tela é exatamente o que vai para o arquivo.
 *
 * `DESENHO_CARIMBO_JS` é o desenho comum (contrato do carimbo, igual ao CARIMBO_HTML do app):
 * fonte max(14, round(min(w,h)*0.028)) px sans-serif, linha round(fs*1.32), margem
 * round(fs*0.7), barra max(4, round(fs*0.28)); faixa rgba(10,24,31,0.68) na largura toda,
 * barra #f0a15c; linha 0 #ffd7ad negrito, linha 1 branco negrito, demais branco; sombra
 * rgba(0,0,0,.6) blur 2; texto que não cabe encolhe até 70% e depois corta com "...";
 * 'SUPERIOR' põe a faixa no topo. Fica numa string à parte para ser copiado LITERALMENTE
 * por quem precisar do mesmo desenho.
 *
 * Protocolo. RN → página: `window.__cmd({...})` com `cmd` = "abrir" | "foto" | "gravar" |
 * "parar" | "fechar". Página → RN (postMessage JSON): PRONTO, CAMERA_OK, CAMERA_ERRO, FOTO,
 * GRAVANDO, TEMPO, VIDEO_PARTE (base64 em pedaços), VIDEO_FIM, ERRO.
 *
 * Offline: tudo inline, nada é carregado de fora.
 */

export const DESENHO_CARIMBO_JS = `
  // Encolhe a fonte até 70% para caber; se ainda não couber, corta com reticências.
  function escreverCarimbo(ctx, texto, x, y, larguraMax, fs, negrito) {
    var t = String(texto == null ? "" : texto);
    var tam = fs;
    var minimo = Math.round(fs * 0.7);
    for (;;) {
      ctx.font = (negrito ? "bold " : "") + tam + "px sans-serif";
      if (ctx.measureText(t).width <= larguraMax || tam <= minimo) break;
      tam -= 1;
    }
    if (ctx.measureText(t).width > larguraMax) {
      while (t.length > 1 && ctx.measureText(t + "...").width > larguraMax) t = t.slice(0, -1);
      t = t + "...";
    }
    ctx.fillText(t, x, y);
  }

  // Desenha a faixa em (w x h). posicao: "SUPERIOR" = topo; qualquer outra = rodapé.
  // Devolve a altura da faixa (0 sem linhas).
  function desenharCarimbo(ctx, w, h, linhas, posicao) {
    linhas = linhas || [];
    if (!linhas.length) return 0;
    var fs = Math.max(14, Math.round(Math.min(w, h) * 0.028));
    var lh = Math.round(fs * 1.32);
    var pad = Math.round(fs * 0.7);
    var barra = Math.max(4, Math.round(fs * 0.28));
    var faixa = pad * 2 + lh * linhas.length;
    var topo = posicao === "SUPERIOR" ? 0 : h - faixa;

    ctx.save();
    ctx.fillStyle = "rgba(10, 24, 31, 0.68)";
    ctx.fillRect(0, topo, w, faixa);
    ctx.fillStyle = "#f0a15c";
    ctx.fillRect(0, topo, barra, faixa);

    ctx.textBaseline = "top";
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 2;
    var x = barra + pad;
    var larguraMax = w - x - pad;
    for (var i = 0; i < linhas.length; i++) {
      ctx.fillStyle = i === 0 ? "#ffd7ad" : "#ffffff";
      escreverCarimbo(ctx, linhas[i], x, topo + pad + i * lh + Math.round((lh - fs) / 2), larguraMax, fs, i <= 1);
    }
    ctx.restore();
    return faixa;
  }

  // "dd/MM/yyyy HH:mm:ss" montado à mão (nunca toLocaleString).
  function dataHoraCarimbo(d) {
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return p(d.getDate()) + "/" + p(d.getMonth() + 1) + "/" + d.getFullYear() + " " +
      p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
`;

export const CARIMBO_CAMERA_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  html, body { margin: 0; height: 100%; background: #000; overflow: hidden; }
  #tela { position: absolute; left: 0; top: 0; width: 100%; height: 100%; object-fit: contain; }
  #fonte { position: absolute; left: 0; top: 0; width: 2px; height: 2px; opacity: 0; pointer-events: none; }
</style>
</head>
<body>
<video id="fonte" playsinline muted autoplay></video>
<canvas id="tela"></canvas>
<script>
(function () {
${DESENHO_CARIMBO_JS}

  function enviar(o) {
    var s = JSON.stringify(o);
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(s);
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(s, "*");
    }
  }

  var fonte = document.getElementById("fonte");
  var tela = document.getElementById("tela");
  var ctx = tela.getContext("2d");
  var cfg = null;          // o último "abrir"
  var stream = null;
  var desenhando = false;
  var gravador = null;
  var partes = [];
  var inicioGravacao = 0;
  var tique = null;
  var limite = null;
  var mimeGravacao = "";

  function linhasAgora() {
    var linhas = (cfg && cfg.linhas) ? cfg.linhas.slice() : [];
    if (cfg && cfg.relogio >= 0 && cfg.relogio < linhas.length) {
      linhas[cfg.relogio] = dataHoraCarimbo(new Date(Date.now() + (cfg.deslocamentoMs || 0)));
    }
    return linhas;
  }

  // Tamanho do canvas: o do quadro da câmera, com o lado maior limitado.
  function ajustarTela() {
    var w = fonte.videoWidth, h = fonte.videoHeight;
    if (!w || !h) return false;
    var maior = Math.max(w, h);
    var limiteLado = (cfg && cfg.ladoMaior) || 1280;
    var k = maior > limiteLado ? limiteLado / maior : 1;
    var cw = Math.round(w * k / 2) * 2, ch = Math.round(h * k / 2) * 2;
    if (tela.width !== cw || tela.height !== ch) { tela.width = cw; tela.height = ch; }
    return true;
  }

  function quadro() {
    if (!desenhando) return;
    if (ajustarTela()) {
      ctx.drawImage(fonte, 0, 0, tela.width, tela.height);
      if (cfg && cfg.carimbar) desenharCarimbo(ctx, tela.width, tela.height, linhasAgora(), cfg.posicao);
    }
    requestAnimationFrame(quadro);
  }

  function pararCamera() {
    desenhando = false;
    if (stream) { stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); }
    stream = null;
    try { fonte.srcObject = null; } catch (e) {}
  }

  function abrir(c) {
    pararGravacao(true);
    pararCamera();
    cfg = c || {};
    var video = cfg.modo === "video";
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      enviar({ tipo: "CAMERA_ERRO", erro: "Câmera indisponível neste aparelho (getUserMedia)." });
      return;
    }
    var restricoes = {
      video: {
        facingMode: cfg.frente === false ? "environment" : "user",
        width: { ideal: video ? 1280 : 1920 },
        height: { ideal: video ? 720 : 1080 }
      },
      audio: video && cfg.audio !== false
    };
    navigator.mediaDevices.getUserMedia(restricoes).catch(function (e) {
      // Sem microfone (permissão negada): grava sem áudio em vez de não gravar.
      if (restricoes.audio) { restricoes.audio = false; return navigator.mediaDevices.getUserMedia(restricoes); }
      throw e;
    }).then(function (s) {
      stream = s;
      fonte.srcObject = s;
      return fonte.play();
    }).then(function () {
      desenhando = true;
      requestAnimationFrame(quadro);
      var espera = 0;
      (function pronto() {
        if (fonte.videoWidth && fonte.videoHeight) {
          enviar({ tipo: "CAMERA_OK", largura: fonte.videoWidth, altura: fonte.videoHeight,
                   audio: !!(stream && stream.getAudioTracks().length) });
        } else if (espera++ < 100) { setTimeout(pronto, 50); }
      })();
    }).catch(function (e) {
      enviar({ tipo: "CAMERA_ERRO", erro: String((e && (e.name + ": " + e.message)) || e) });
    });
  }

  function foto() {
    // ajustarTela AQUI também: o laço de quadros não roda com a página fora da tela, e o
    // canvas ficaria no tamanho padrão (300x150).
    if (!desenhando || !ajustarTela()) { enviar({ tipo: "ERRO", erro: "câmera ainda não está pronta" }); return; }
    // Redesenha AGORA: a hora carimbada é a do toque, não a do último quadro.
    ctx.drawImage(fonte, 0, 0, tela.width, tela.height);
    if (cfg && cfg.carimbar) desenharCarimbo(ctx, tela.width, tela.height, linhasAgora(), cfg.posicao);
    var url = tela.toDataURL("image/jpeg", (cfg && cfg.qualidade) || 0.85);
    enviar({ tipo: "FOTO", base64: url.split(",")[1], largura: tela.width, altura: tela.height });
  }

  function escolherMime() {
    var opcoes = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4;codecs=avc1,mp4a.40.2",
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm"
    ];
    for (var i = 0; i < opcoes.length; i++) {
      try { if (window.MediaRecorder && MediaRecorder.isTypeSupported(opcoes[i])) return opcoes[i]; } catch (e) {}
    }
    return "";
  }

  function gravar() {
    if (!desenhando || !ajustarTela()) { enviar({ tipo: "ERRO", erro: "câmera ainda não está pronta" }); return; }
    if (gravador) return;
    if (!window.MediaRecorder || !tela.captureStream) {
      enviar({ tipo: "ERRO", erro: "Este aparelho não grava vídeo pelo navegador (MediaRecorder)." });
      return;
    }
    mimeGravacao = escolherMime();
    var saida = tela.captureStream(30);
    if (stream) stream.getAudioTracks().forEach(function (t) { saida.addTrack(t); });
    try {
      var op = { videoBitsPerSecond: (cfg && cfg.bitrate) || 1500000, audioBitsPerSecond: 64000 };
      if (mimeGravacao) op.mimeType = mimeGravacao;
      gravador = new MediaRecorder(saida, op);
    } catch (e) {
      enviar({ tipo: "ERRO", erro: "MediaRecorder: " + String((e && e.message) || e) });
      gravador = null;
      return;
    }
    partes = [];
    gravador.ondataavailable = function (ev) { if (ev.data && ev.data.size) partes.push(ev.data); };
    gravador.onstop = finalizarGravacao;
    gravador.start(1000);
    inicioGravacao = Date.now();
    enviar({ tipo: "GRAVANDO", mime: gravador.mimeType || mimeGravacao });
    tique = setInterval(function () {
      enviar({ tipo: "TEMPO", segundos: Math.floor((Date.now() - inicioGravacao) / 1000) });
    }, 1000);
    var limiteSeg = (cfg && cfg.limiteSegundos) || 30;
    limite = setTimeout(function () { pararGravacao(false); }, limiteSeg * 1000 + 150);
  }

  var descartar = false;
  function pararGravacao(semEnviar) {
    if (tique) { clearInterval(tique); tique = null; }
    if (limite) { clearTimeout(limite); limite = null; }
    if (!gravador) return;
    descartar = !!semEnviar;
    try { if (gravador.state !== "inactive") gravador.stop(); else finalizarGravacao(); } catch (e) { finalizarGravacao(); }
  }

  function finalizarGravacao() {
    var g = gravador;
    gravador = null;
    if (!g) return;
    var duracao = (Date.now() - inicioGravacao) / 1000;
    var tipo = (g.mimeType || mimeGravacao || "video/webm").split(";")[0];
    var blob = new Blob(partes, { type: tipo });
    partes = [];
    if (descartar) { descartar = false; return; }

    // Capa (prévia) pequena: o último quadro.
    var capa = "";
    try {
      var c2 = document.createElement("canvas");
      var k = 360 / Math.max(tela.width, tela.height);
      c2.width = Math.round(tela.width * k); c2.height = Math.round(tela.height * k);
      c2.getContext("2d").drawImage(tela, 0, 0, c2.width, c2.height);
      capa = c2.toDataURL("image/jpeg", 0.7).split(",")[1];
    } catch (e) {}

    var leitor = new FileReader();
    leitor.onerror = function () { enviar({ tipo: "ERRO", erro: "não foi possível ler o vídeo gravado" }); };
    leitor.onload = function () {
      var b64 = String(leitor.result || "").split(",")[1] || "";
      var TAM = 512 * 1024;
      var total = Math.ceil(b64.length / TAM);
      for (var i = 0; i < total; i++) {
        enviar({ tipo: "VIDEO_PARTE", i: i, total: total, dados: b64.slice(i * TAM, (i + 1) * TAM) });
      }
      enviar({ tipo: "VIDEO_FIM", total: total, mime: tipo, bytes: blob.size, duracao: duracao, capa: capa,
               largura: tela.width, altura: tela.height });
    };
    leitor.readAsDataURL(blob);
  }

  window.__cmd = function (m) {
    try {
      if (!m) return;
      if (m.cmd === "abrir") abrir(m);
      else if (m.cmd === "foto") foto();
      else if (m.cmd === "gravar") gravar();
      else if (m.cmd === "parar") pararGravacao(false);
      else if (m.cmd === "fechar") { pararGravacao(true); pararCamera(); }
    } catch (e) {
      enviar({ tipo: "ERRO", erro: String((e && e.message) || e) });
    }
  };
  window.addEventListener("pagehide", function () { pararGravacao(true); pararCamera(); });
  enviar({ tipo: "PRONTO" });
})();
</script>
</body>
</html>`;
