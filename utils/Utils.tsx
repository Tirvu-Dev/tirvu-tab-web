import React from "react";
import { Text, View } from "react-native";
import Toast, { BaseToast, ErrorToast } from "react-native-toast-message";
import { TC, TM } from "@/utils/i18n";

export enum AlertTypes {
  info = "info",
  danger = "error",
  warning = "warning",
  success = "success",
}

export const Utils = {
  // TM: a mensagem pode vir pronta de um serviço ou do servidor (em português); texto já
  // passado por T() volta igual.
  Alert: (tipo: AlertTypes, mensagem: string, titulo: string = TC("Aviso")) => {
    Toast.show({
      type: tipo,
      text1: TM(titulo),
      text2: TM(mensagem),
      position: "top",
      visibilityTime: 4000,
      autoHide: true,
      topOffset: 60,
    });
  },

  formatDate: (date: Date, format: string = "DD/MM/YYYY"): string => {
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = String(d.getFullYear());

    if (format === "DD/MM/YYYY") {
      return `${day}/${month}/${year}`;
    }

    return date.toLocaleDateString();
  },
};

export const toastConfig = {
  success: (props: any) => (
    <BaseToast
      {...props}
      text1NumberOfLines={0}
      text2NumberOfLines={0}
      style={{
        borderLeftColor: "#10b981",
        borderLeftWidth: 6,
        backgroundColor: "#f0fdf4",
        minHeight: 80,
        height: undefined,
        width: "90%",
        borderRadius: 8,
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 3.84,
        elevation: 5,
      }}
      contentContainerStyle={{
        paddingHorizontal: 15,
        paddingVertical: 12,
      }}
      text1Style={{
        fontSize: 16,
        fontWeight: "700",
        color: "#000000",
      }}
      text2Style={{
        fontSize: 14,
        color: "#4b5563", // Cinza escuro neutro
        fontWeight: "400",
      }}
      renderLeadingIcon={() => (
        <View
          style={{
            justifyContent: "center",
            alignItems: "center",
            width: 50,
            marginLeft: 15, // Margem adicionada
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: "#10b981",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text
              style={{ fontSize: 20, color: "#ffffff", fontWeight: "bold" }}
            >
              ✓
            </Text>
          </View>
        </View>
      )}
    />
  ),

  error: (props: any) => (
    <ErrorToast
      {...props}
      text1NumberOfLines={0}
      text2NumberOfLines={0}
      style={{
        borderLeftColor: "#ef4444",
        borderLeftWidth: 6,
        backgroundColor: "#fef2f2",
        minHeight: 80,
        height: undefined,
        width: "90%",
        borderRadius: 8,
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 3.84,
        elevation: 5,
      }}
      contentContainerStyle={{
        paddingHorizontal: 15,
        paddingVertical: 12,
      }}
      text1Style={{
        fontSize: 16,
        fontWeight: "700",
        color: "#000000",
      }}
      text2Style={{
        fontSize: 14,
        color: "#4b5563", // Cinza escuro neutro
        fontWeight: "400",
      }}
      renderLeadingIcon={() => (
        <View
          style={{
            justifyContent: "center",
            alignItems: "center",
            width: 50,
            marginLeft: 15, // Margem adicionada
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: "#ef4444",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text
              style={{ fontSize: 20, color: "#ffffff", fontWeight: "bold" }}
            >
              ✕
            </Text>
          </View>
        </View>
      )}
    />
  ),

  warning: (props: any) => (
    <BaseToast
      {...props}
      text1NumberOfLines={0}
      text2NumberOfLines={0}
      style={{
        borderLeftColor: "#f97316",
        borderLeftWidth: 6,
        backgroundColor: "#fff7ed",
        minHeight: 80,
        height: undefined,
        width: "90%",
        borderRadius: 8,
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 3.84,
        elevation: 5,
      }}
      contentContainerStyle={{
        paddingHorizontal: 15,
        paddingVertical: 12,
      }}
      text1Style={{
        fontSize: 16,
        fontWeight: "700",
        color: "#000000",
      }}
      text2Style={{
        fontSize: 14,
        color: "#4b5563", // Cinza escuro neutro
        fontWeight: "400",
      }}
      renderLeadingIcon={() => (
        <View
          style={{
            justifyContent: "center",
            alignItems: "center",
            width: 50,
            marginLeft: 15, // Margem adicionada
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: "#f97316",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text
              style={{ fontSize: 20, color: "#ffffff", fontWeight: "bold" }}
            >
              !
            </Text>
          </View>
        </View>
      )}
    />
  ),

  info: (props: any) => (
    <BaseToast
      {...props}
      text1NumberOfLines={0}
      text2NumberOfLines={0}
      style={{
        borderLeftColor: "#3b82f6",
        borderLeftWidth: 6,
        backgroundColor: "#eff6ff",
        minHeight: 80,
        height: undefined,
        width: "90%",
        borderRadius: 8,
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 3.84,
        elevation: 5,
      }}
      contentContainerStyle={{
        paddingHorizontal: 15,
        paddingVertical: 12,
      }}
      text1Style={{
        fontSize: 16,
        fontWeight: "700",
        color: "#000000",
      }}
      text2Style={{
        fontSize: 14,
        color: "#4b5563", // Cinza escuro neutro
        fontWeight: "400",
      }}
      renderLeadingIcon={() => (
        <View
          style={{
            justifyContent: "center",
            alignItems: "center",
            width: 50,
            marginLeft: 15, // Margem adicionada
          }}
        >
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: "#3b82f6",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text
              style={{ fontSize: 18, color: "#ffffff", fontWeight: "bold" }}
            >
              i
            </Text>
          </View>
        </View>
      )}
    />
  ),
};

export const validaCpf = (cpf: any): boolean => {
  // Remove caracteres não numéricos
  const cpfLimpo = String(cpf).replace(/\D/g, '');

  // Verifica se tem 11 dígitos ou é sequência inválida (ex: 111.111.111-11)
  if (cpfLimpo.length !== 11 || /^(\d)\1{10}$/.test(cpfLimpo)) return false;

  // Valida primeiro dígito verificador
  let soma = 0;
  for (let i = 0; i < 9; i++) soma += parseInt(cpfLimpo[i]) * (10 - i);
  let resto = (soma * 10) % 11;
  if (resto === 10 || resto === 11) resto = 0;
  if (resto !== parseInt(cpfLimpo[9])) return false;

  // Valida segundo dígito verificador
  soma = 0;
  for (let i = 0; i < 10; i++) soma += parseInt(cpfLimpo[i]) * (11 - i);
  resto = (soma * 10) % 11;
  if (resto === 10 || resto === 11) resto = 0;
  if (resto !== parseInt(cpfLimpo[10])) return false;

  return true;
};

export const Theme = {
  FontFamily: {
    Default: 'Montserrat_400Regular',
    Medium: 'Montserrat_500Medium',
    SemiBold: 'Montserrat_600SemiBold',
    Bold: 'Montserrat_700Bold',
  },

  Colors: {
    Primary: `#294956`,
    Danger: `#ef4444`,
    Warning: `#f97316`,
    Success: `#10b981`,
  },
};
