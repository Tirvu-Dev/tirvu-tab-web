# Referência — TirvuTab (web)

Fonte do comportamento que este app porta para mobile: `https://tab.tirvumais.com.br/indexTab.html`.

Os `.js` desta pasta são os arquivos **publicados** (ofuscados) já **desofuscados** —
o array de strings foi resolvido e as chamadas do decoder substituídas pelos literais.
Servem só de **consulta**: nada aqui é compilado no app.

| Arquivo | O que documenta |
|---|---|
| `indexTab.html` | Telas e ids dos campos (`txtTirvuID`, `txtTirvuTab`, …) |
| `index-tab.js` | Login em 2 passos, payload da batida e o retorno pipe-delimitado |
| `deteccao-facial-tab.js` | `FaceLimiares`/`FaceConfig`, a galeria, o `Matcher` 1:N e a calibração |

## Contratos extraídos

**Autenticação** — header `Hash`, não `Authorization: Bearer`. É a diferença
estrutural em relação ao app do colaborador (que usa o JWT do t-credentials).

```
GET  Login/ValidarHash                          → { hash_user, img_logo, img_logo_horizontal, img_logo_horizontal_branco }
     (o TirvuID digitado vai no header Hash; hash_user vazio = TirvuID inválido)

GET  TirvuTab/validarTirvuTab?tirvuTab=T-0000   → [ { id_adm_cliente_tab, id_adm_cliente, nome_razao, ativado } ]
     (lista vazia = TAB inexistente NAQUELE tenant; ativado==='A' = já em uso)
```

**Biometrias**

```
GET  Facial/listaBiometrias?CodigoCliente=&ComFotos=N
GET  Facial/foto?CodigoFacial=
POST Facial/CadastraFace          { cpf, id_adm_colaborador, id_adm_cliente, foto, descritor, modo_cadastro:'T' }
POST Facial/ExcluirFace?CodigoFacial=
POST Facial/atualizarDescritor    { id_adm_colaborador_facial, descritor }
```

✅ O `descritor` do banco é **diretamente utilizável pelo app**. O app roda o MESMO
motor do web — ArcFace `w600k_mbf`, descritor `v10`, mesmo alinhamento por 5 pontos,
mesmo formato serializado (`"v10:f1,f2,…"`). `FaceGaleria` lê o campo e monta o índice
sem baixar foto nenhuma; é isso que faz um posto de milhares de pessoas carregar em
segundos. Ver `services/FaceArcFace.ts`.

Descritores de outras versões (`v3` do face-api, `v101` do motor de reserva) convivem
no mesmo campo: cada lado só aceita o próprio espaço (`FaceEngine.desserializar`
devolve `null` para versão diferente), e o que for recusado entra na fila de
reprocessamento e volta ao banco por `atualizarDescritor` — reprocessado **uma vez
pela frota inteira**, não uma vez por tablet.

**Ponto**

```
POST Ponto/registrarPontoSemFoto  → "ok|id_rh_ponto|horario_minimo|bloqueado|origem|hora|duplicado"
POST Ponto/registrarFoto          { ...mesmo payload, id_rh_ponto, foto: <base64> }
```

Payload da batida (campo a campo em `services/Sync.tsx → _enviarPontoOnline`).
Os dois que importam: `origem: 'T'` (coletor Tab) e `id_rh_ponto_tipo: 0` — o
coletor **não** escolhe entrada/pausa/retorno/saída, quem resolve é o backend pela
jornada e pelo último registro do colaborador.

Pela mesma razão o app **não** manda `data_competencia`, igual ao web: competência é a
data da JORNADA, não a do calendário, e no turno noturno as duas divergem (a saída das
07h pertence à jornada que começou às 19h do dia anterior). Quem faz essa conta é o
backend (`@DtCompetencia`); sem a jornada — que o coletor nunca recebe — qualquer cálculo
local erra a virada da noite. O único campo de tempo que o app acrescenta ao payload do
web é o `data_log`, porque a batida drenada horas depois precisa levar o instante do
evento.

## O que foi mudado de propósito no porte

| Web | App | Por quê |
|---|---|---|
| face-api / ArcFace (ONNX) | **o MESMO ArcFace (ONNX)** | Espaço de embedding único: o app lê e escreve o descritor do banco |
| Descritor vem do banco | Idem — descritor vem do banco | Foto só é baixada para biometria sem descritor no espaço atual, em 2º plano |
| Cache em IndexedDB | Cache em arquivo JSON versionado | Não existe IndexedDB em RN; o arquivo sobrevive a reinstalação de bundle |
| `?validacao=S` na URL libera TAB em uso | Modal de confirmação | Ninguém digita query string num tablet de parede |
| Sem prova de vida | `anti_spoof.tflite` após o match | Coletor compartilhado: o ataque óbvio é a foto do colega |
| Online-first | Fila offline (`services/Sync.tsx`) | Mesma arquitetura do app do colaborador |
