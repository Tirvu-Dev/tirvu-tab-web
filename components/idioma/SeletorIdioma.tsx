// Seletor de idioma do coletor, no Acesso restrito › Modo quiosque (PainelQuiosque). A
// escolha fica só neste tablet (utils/i18n.ts) e, ao trocar, a navegação é remontada em
// app/_layout.tsx. Mesmo componente do app colaborador.
import { definirIdioma, IDIOMAS, T, useIdioma, type Idioma } from "@/utils/i18n";
import { MaterialIcons } from "@expo/vector-icons";
import { Pressable, Text, View } from "react-native";

const PRIMARY = "#294956";

// Cada idioma escrito nele mesmo: quem não entende o atual acha o seu.
const NOMES: Record<Idioma, string> = {
  pt: "Português",
  en: "English",
  es: "Español",
};

export default function SeletorIdioma() {
  const atual = useIdioma();
  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 16,
        borderWidth: 1,
        borderColor: "#dde7ec",
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <MaterialIcons name="translate" size={18} color={PRIMARY} />
        <Text style={{ color: PRIMARY, fontWeight: "800", marginLeft: 8 }}>
          {T("Idioma")}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {IDIOMAS.map((i) => {
          const ativo = i === atual;
          return (
            <Pressable
              key={i}
              onPress={() => void definirIdioma(i)}
              accessibilityRole="button"
              accessibilityState={{ selected: ativo }}
              style={{
                flex: 1,
                alignItems: "center",
                paddingVertical: 10,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: ativo ? PRIMARY : "#dde7ec",
                backgroundColor: ativo ? PRIMARY : "#f6f9fa",
              }}
            >
              <Text style={{ color: ativo ? "white" : PRIMARY, fontWeight: "700" }}>
                {NOMES[i]}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
