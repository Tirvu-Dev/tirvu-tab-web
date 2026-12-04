/**
 * Stub iOS/web do TirvuQuiosque.
 *
 * O módulo nativo é ANDROID-ONLY (`"platforms": ["android"]`): no iPad o equivalente
 * é o Acesso Guiado ou o modo de app único do MDM, que um app não liga sozinho.
 *
 * ⚠️ Este arquivo existe para o Metro resolver o import fora do Android (o Metro
 * resolve imports em tempo de build, não de execução) e para o `tsc` enxergar o
 * tipo. `null` = indisponível, e services/Quiosque.ts trata isso como "sem quiosque".
 */
import type { TirvuQuiosqueModule } from "./tipos";

const TirvuQuiosque: TirvuQuiosqueModule | null = null;

export default TirvuQuiosque;
