/**
 * Entrada do TirvuTab web (package.json "main"). Prepara o que é só do navegador ANTES de o app
 * subir, e depois entrega para o expo-router como no app nativo.
 *
 *  - web/desktop: layout de desktop (painel centralizado e laterais). Precisa vir antes porque
 *    ajusta o `Dimensions` que as telas leem no primeiro render.
 */
import "./desktop";
import "expo-router/entry";
