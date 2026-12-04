import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from "@gorhom/bottom-sheet";
import { forwardRef, useCallback } from "react";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T } from "@/utils/i18n";

const TEXTO_ESCURO = "#0f2b35";
const TEXTO_SUAVE = "#7d95a1";

/** Uma linha do menu. O ícone é o mesmo que a opção tinha quando vivia solta no
 *  cabeçalho — quem já usava o coletor reconhece a digital do acesso restrito. */
export type OpcaoMenu = {
  chave: string;
  rotulo: string;
  descricao: string;
  icone: keyof typeof Ionicons.glyphMap;
  /** Bolinha de alerta no canto do ícone (batidas pendentes, por exemplo). */
  alerta?: boolean;
};

/**
 * Menu do coletor — o "três pontinhos" do cabeçalho da Home.
 *
 * O cabeçalho tinha UM atalho solto (a digital do acesso restrito) e ia ganhar
 * mais dois. Três ícones lado a lado num cabeçalho que já tem duas logos e o
 * código do TAB viram ruído, e nenhum deles se explica sozinho: a digital podia
 * ser tanto "cadastrar biometria" quanto "bater ponto". No menu cada opção vem
 * com rótulo e uma linha de contexto, e o cabeçalho volta a ter um alvo só.
 *
 * A folha é `enableDynamicSizing` de propósito: ela cresce com o número de
 * opções, sem snap point fixo para manter sincronizado a cada item novo.
 */
const MenuHome = forwardRef<
  BottomSheetModal,
  {
    opcoes: OpcaoMenu[];
    aoEscolher: (chave: string) => void;
    /** Abriu/fechou. A Home não deixa a tela descansar com o menu aberto. */
    aoMudar?: (aberto: boolean) => void;
    /** Nome do posto vinculado, no rodapé — só para situar quem abre o menu. */
    rodape?: string | null;
  }
>(function MenuHome({ opcoes, aoEscolher, aoMudar, rodape }, ref) {
  const insets = useSafeAreaInsets();

  const backdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        pressBehavior="close"
      />
    ),
    [],
  );

  return (
    <BottomSheetModal
      ref={ref}
      enableDynamicSizing
      enablePanDownToClose
      onChange={(indice) => aoMudar?.(indice >= 0)}
      onDismiss={() => aoMudar?.(false)}
      backdropComponent={backdrop}
      handleIndicatorStyle={{ backgroundColor: "#c3d4db", width: 44 }}
      backgroundStyle={{
        backgroundColor: "white",
        borderTopLeftRadius: 26,
        borderTopRightRadius: 26,
      }}
    >
      <BottomSheetView
        style={{
          paddingHorizontal: 18,
          // Sem o inset, a última opção fica embaixo da barra de navegação de 3
          // botões — e só nos aparelhos que a usam, que é o pior tipo de bug.
          paddingBottom: insets.bottom + 18,
        }}
      >
        <Text
          style={{
            color: TEXTO_ESCURO,
            fontFamily: Theme.FontFamily.Bold,
            fontSize: 17,
            marginBottom: 2,
          }}
        >
          {T("Opções do coletor")}
        </Text>
        <Text style={{ color: TEXTO_SUAVE, fontSize: 12, marginBottom: 14 }}>
          {rodape
            ? T("Posto {toUpperCase}", { toUpperCase: String(rodape).toUpperCase() })
            : T("Ações fora do registro de ponto")}
        </Text>

        {opcoes.map((opcao) => (
          <Pressable
            key={opcao.chave}
            onPress={() => aoEscolher(opcao.chave)}
            android_ripple={{ color: "rgba(41,73,86,0.08)" }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 14,
              paddingVertical: 14,
              paddingHorizontal: 12,
              borderRadius: 16,
              backgroundColor: pressed ? "#eef4f7" : "transparent",
            })}
          >
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "#eaf1f5",
              }}
            >
              <Ionicons
                name={opcao.icone}
                size={21}
                color={Theme.Colors.Primary}
              />
              {opcao.alerta ? (
                <View
                  style={{
                    position: "absolute",
                    top: 3,
                    right: 3,
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    borderWidth: 2,
                    borderColor: "white",
                    backgroundColor: Theme.Colors.Warning,
                  }}
                />
              ) : null}
            </View>

            <View style={{ flex: 1 }}>
              <Text
                style={{
                  color: TEXTO_ESCURO,
                  fontFamily: Theme.FontFamily.SemiBold,
                  fontSize: 15,
                }}
              >
                {opcao.rotulo}
              </Text>
              <Text
                style={{ color: TEXTO_SUAVE, fontSize: 12, marginTop: 1 }}
              >
                {opcao.descricao}
              </Text>
            </View>

            <Ionicons name="chevron-forward" size={18} color="#c3d4db" />
          </Pressable>
        ))}
      </BottomSheetView>
    </BottomSheetModal>
  );
});

export default MenuHome;
