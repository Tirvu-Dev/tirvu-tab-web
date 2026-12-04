import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T } from "@/utils/i18n";

/**
 * Leitor do QR de vínculo do coletor.
 *
 * O vínculo são dois códigos digitados à mão num tablet de parede: o Tirvu ID
 * (que identifica o tenant) e o Tirvu TAB (`T-373`, que identifica o aparelho).
 * Os dois são sequências sem significado, e digitar errado dá mensagens que não
 * ajudam ninguém no posto — "Tirvu ID inválido" não diz QUAL caractere saiu
 * torto. O QR sai do card do dispositivo no TirvuAdm e resolve os dois de uma vez.
 *
 * ⚠️ O conteúdo do QR é DADO, não instrução: qualquer um pode imprimir um QR e
 * colar na parede. Por isso o formato é estrito e prefixado (ver `lerQrVinculo`),
 * e o que sai daqui ainda passa pelas MESMAS validações de quem digitou —
 * `ValidarHash` para o ID e `validarTirvuTab` para o TAB, incluindo a recusa de
 * um TAB já em uso em outro aparelho. O QR economiza digitação, não confiança.
 */

/** Prefixo do QR de vínculo. */
const ESQUEMA = "tirvutab://vincular";

export type DadosVinculo = { tirvuId: string; tirvuTab: string };

/**
 * Interpreta o conteúdo lido. Devolve `null` para qualquer coisa que não seja
 * exatamente um QR de vínculo.
 *
 * O prefixo existe para não confundir com os OUTROS QRs do sistema — o do posto
 * (`id|hash`, em `clientes.js`) e o da ronda. Sem ele, um `1|REALJG` lido por
 * engano viraria um Tirvu ID cheio de lixo e uma mensagem de erro sem sentido.
 */
export function lerQrVinculo(bruto: string): DadosVinculo | null {
  const texto = String(bruto ?? "").trim();
  if (!texto.toLowerCase().startsWith(ESQUEMA)) return null;

  const query = texto.slice(texto.indexOf("?") + 1);
  if (!query || query === texto) return null;

  const params = new URLSearchParams(query);
  const tirvuId = (params.get("id") ?? "").trim().toUpperCase();
  const tirvuTab = (params.get("tab") ?? "").trim().toUpperCase();
  if (!tirvuId || !tirvuTab) return null;

  return { tirvuId, tirvuTab };
}

export default function LeitorQrVinculo({
  visivel,
  aoFechar,
  aoLer,
}: {
  visivel: boolean;
  aoFechar: () => void;
  aoLer: (dados: DadosVinculo) => void;
}) {
  const insets = useSafeAreaInsets();
  const [permissao, pedirPermissao] = useCameraPermissions();
  const [erro, setErro] = useState<string | null>(null);
  /**
   * O que foi lido, à espera do "Confirmar".
   *
   * O QR não vincula sozinho de propósito. Ele é lido de uma tela do TirvuAdm que
   * costuma ter VÁRIOS cards de coletor lado a lado, e a câmera pega o que estiver
   * na mira — inclusive o do aparelho vizinho. Vincular direto transformaria um
   * erro de mira em coletor no posto errado, e desfazer isso é desvincular no
   * TirvuAdm e refazer tudo. Ler é barato; confirmar custa um toque.
   */
  const [lido, setLido] = useState<DadosVinculo | null>(null);

  /**
   * O `onBarcodeScanned` dispara a cada quadro em que o código aparece. Sem esta
   * trava, um QR parado na frente da câmera chamaria `aoLer` dezenas de vezes e
   * dispararia a validação em paralelo consigo mesma.
   */
  const jaLeuRef = useRef(false);

  useEffect(() => {
    if (!visivel) return;
    jaLeuRef.current = false;
    setErro(null);
    setLido(null);
    if (permissao && !permissao.granted) pedirPermissao().catch(() => {});
  }, [visivel, permissao, pedirPermissao]);

  const aoDetectar = useCallback(
    ({ data }: { data: string }) => {
      if (jaLeuRef.current) return;

      const dados = lerQrVinculo(data);
      if (!dados) {
        // Não fecha nem trava: no posto é comum apontar para o QR errado (o do
        // posto, o de uma nota fiscal). Explicar e continuar lendo é o que deixa
        // a pessoa simplesmente virar o aparelho para o código certo.
        setErro(T("Este QR não é o de vínculo do coletor."));
        return;
      }

      // Trava a leitura e mostra a confirmação. A câmera é DESMONTADA junto (ver
      // o render): deixá-la viva atrás do painel manteria o detector rodando a
      // cada quadro sem ninguém para receber o resultado.
      jaLeuRef.current = true;
      setErro(null);
      setLido(dados);
    },
    [],
  );

  const lerDeNovo = useCallback(() => {
    setLido(null);
    setErro(null);
    jaLeuRef.current = false;
  }, []);

  const semPermissao = permissao != null && !permissao.granted;

  return (
    <Modal
      visible={visivel}
      animationType="slide"
      onRequestClose={aoFechar}
      supportedOrientations={["portrait", "landscape"]}
    >
      <View style={{ flex: 1, backgroundColor: "#08181f" }}>
        <View
          style={{
            paddingTop: insets.top + 12,
            paddingHorizontal: 16,
            paddingBottom: 12,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Pressable
            onPress={aoFechar}
            hitSlop={12}
            style={{
              width: 40,
              height: 40,
              borderRadius: 20,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "rgba(255,255,255,0.12)",
            }}
          >
            <Ionicons name="close" size={20} color="white" />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text
              style={{
                color: "white",
                fontSize: 16,
                fontFamily: Theme.FontFamily.Bold,
              }}
            >
              {T("Vincular via QR Code")}
            </Text>
            <Text style={{ color: "rgba(255,255,255,0.6)", fontSize: 12 }}>
              {lido
                ? T("Confira os dados antes de vincular")
                : T("Aponte para o QR do dispositivo no TirvuAdm")}
            </Text>
          </View>
        </View>

        <View style={{ flex: 1 }}>
          {semPermissao ? (
            <View
              style={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
                padding: 32,
                gap: 14,
              }}
            >
              <Ionicons name="camera-outline" size={44} color="#7d95a1" />
              <Text
                style={{
                  color: "rgba(255,255,255,0.8)",
                  fontSize: 14,
                  textAlign: "center",
                  lineHeight: 20,
                }}
              >
                {T("Sem permissão de câmera. Libere o acesso nas configurações do aparelho para ler o QR — ou informe os códigos manualmente.")}
              </Text>
              <Pressable
                onPress={() => pedirPermissao().catch(() => {})}
                style={{
                  marginTop: 4,
                  paddingHorizontal: 20,
                  height: 46,
                  borderRadius: 14,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: "white",
                }}
              >
                <Text
                  style={{
                    color: Theme.Colors.Primary,
                    fontFamily: Theme.FontFamily.Bold,
                    fontSize: 14,
                  }}
                >
                  {T("Permitir câmera")}
                </Text>
              </Pressable>
            </View>
          ) : lido ? (
            <View style={{ flex: 1, padding: 24, justifyContent: "center" }}>
              <View
                style={{
                  backgroundColor: "white",
                  borderRadius: 20,
                  padding: 22,
                  alignSelf: "center",
                  width: "100%",
                  maxWidth: 460,
                }}
              >
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
                >
                  <Ionicons
                    name="qr-code"
                    size={22}
                    color={Theme.Colors.Primary}
                  />
                  <Text
                    style={{
                      color: "#0f2b35",
                      fontFamily: Theme.FontFamily.Bold,
                      fontSize: 17,
                    }}
                  >
                    {T("QR lido")}
                  </Text>
                </View>

                <Text
                  style={{
                    color: "#5b7683",
                    fontSize: 13,
                    lineHeight: 19,
                    marginTop: 8,
                  }}
                >
                  {T("Confira se é o coletor certo. Vincular o aparelho errado tira o ponto do posto de quem estava usando aquele TAB.")}
                </Text>

                <LinhaDado rotulo={T("Tirvu ID")} valor={lido.tirvuId} />
                <LinhaDado rotulo={T("Tirvu TAB")} valor={lido.tirvuTab} />

                <Pressable
                  onPress={() => aoLer(lido)}
                  style={{
                    marginTop: 22,
                    height: 54,
                    borderRadius: 16,
                    alignItems: "center",
                    justifyContent: "center",
                    flexDirection: "row",
                    gap: 8,
                    backgroundColor: Theme.Colors.Primary,
                  }}
                >
                  <Ionicons name="checkmark" size={19} color="white" />
                  <Text
                    style={{
                      color: "white",
                      fontFamily: Theme.FontFamily.Bold,
                      fontSize: 16,
                    }}
                  >
                    {T("Confirmar e vincular")}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={lerDeNovo}
                  style={{
                    marginTop: 10,
                    height: 48,
                    borderRadius: 14,
                    alignItems: "center",
                    justifyContent: "center",
                    flexDirection: "row",
                    gap: 8,
                  }}
                >
                  <Ionicons name="scan" size={17} color="#526f7b" />
                  <Text style={{ color: "#526f7b", fontSize: 14 }}>
                    {T("Ler outro QR")}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <>
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={aoDetectar}
              />

              {/* Mira. `pointerEvents none` para não roubar o toque de nada. */}
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: 0,
                  bottom: 0,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <View
                  style={{
                    width: 240,
                    height: 240,
                    borderRadius: 24,
                    borderWidth: 3,
                    borderColor: "rgba(255,255,255,0.85)",
                  }}
                />
              </View>
            </>
          )}
        </View>

        {erro ? (
          <View
            style={{
              paddingHorizontal: 20,
              paddingTop: 14,
              paddingBottom: insets.bottom + 18,
              backgroundColor: "rgba(239,68,68,0.16)",
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
            }}
          >
            <Ionicons name="alert-circle" size={18} color="#fecaca" />
            <Text style={{ color: "#fecaca", fontSize: 13, flex: 1 }}>
              {erro}
            </Text>
          </View>
        ) : (
          <View style={{ height: insets.bottom + 18 }} />
        )}
      </View>
    </Modal>
  );
}

/** Rótulo + valor do QR, em monoespaçado: é código, e código se confere caractere
 *  a caractere. Com a fonte de texto, `0`/`O` e `1`/`I` ficam iguais na tela. */
function LinhaDado({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <View
      style={{
        marginTop: 14,
        borderWidth: 1,
        borderColor: "#e1e9ed",
        borderRadius: 14,
        paddingHorizontal: 14,
        paddingVertical: 10,
        backgroundColor: "#f8fbfc",
      }}
    >
      <Text style={{ color: "#7d95a1", fontSize: 11, letterSpacing: 0.4 }}>
        {rotulo.toUpperCase()}
      </Text>
      <Text
        selectable
        style={{
          color: "#0f2b35",
          fontSize: 19,
          letterSpacing: 1.2,
          marginTop: 2,
          fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
        }}
      >
        {valor}
      </Text>
    </View>
  );
}
