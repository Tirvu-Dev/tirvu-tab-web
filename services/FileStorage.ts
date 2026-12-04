import * as FileSystem from 'expo-file-system/legacy';

const FILE_STORAGE_DIR = FileSystem.documentDirectory + 'tirvutab_data/';

async function ensureDirExists() {
  const dirInfo = await FileSystem.getInfoAsync(FILE_STORAGE_DIR);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(FILE_STORAGE_DIR, { intermediates: true });
  }
}

export async function writeJSONFile(filename: string, data: any): Promise<void> {
  try {
    await ensureDirExists();
    const filePath = FILE_STORAGE_DIR + filename;
    const jsonString = JSON.stringify(data);
    await FileSystem.writeAsStringAsync(filePath, jsonString);
  } catch (error) {
    console.error(`Erro ao escrever arquivo ${filename}:`, error);
    throw error;
  }
}

export async function readJSONFile(filename: string): Promise<any | null> {
  try {
    const filePath = FILE_STORAGE_DIR + filename;
    const fileInfo = await FileSystem.getInfoAsync(filePath);
    if (!fileInfo.exists) {
      return null;
    }
    const jsonString = await FileSystem.readAsStringAsync(filePath);
    return JSON.parse(jsonString);
  } catch (error) {
    console.error(`Erro ao ler arquivo ${filename}:`, error);
    return null;
  }
}

/** Caminho absoluto de um arquivo da pasta de dados do app. */
export function dataFilePath(filename: string): string {
  return FILE_STORAGE_DIR + filename;
}

/**
 * Grava um conteúdo JÁ PRONTO de forma atômica: escreve num temporário ao lado e
 * renomeia por cima do definitivo.
 *
 * `writeJSONFile` escreve direto no arquivo final: um app morto no meio da escrita
 * deixa o arquivo truncado, e quem lê depois recebe metade de um JSON. Com o
 * rename, quem lê vê o arquivo ANTIGO inteiro ou o NOVO inteiro, nunca a mistura.
 * No Android o rename substitui o destino de uma vez (`File.renameTo`); no iOS o
 * expo apaga o destino e move — uma janela curta em que o arquivo não existe, que
 * quem lê trata como "sem cache".
 *
 * Recebe o texto pronto, e não o objeto, de propósito: quem precisa gravar um
 * RETRATO coerente (a galeria facial) serializa antes de qualquer `await`.
 */
export async function writeFileAtomic(
  filePath: string,
  content: string,
  encoding: 'utf8' | 'base64' = 'utf8',
): Promise<void> {
  const pasta = filePath.slice(0, filePath.lastIndexOf('/') + 1);
  if (pasta) {
    const info = await FileSystem.getInfoAsync(pasta);
    if (!info.exists) await FileSystem.makeDirectoryAsync(pasta, { intermediates: true });
  }
  const temporario = `${filePath}.tmp`;
  await FileSystem.writeAsStringAsync(temporario, content, { encoding: encoding as any });
  await FileSystem.moveAsync({ from: temporario, to: filePath });
}

export async function deleteJSONFile(filename: string): Promise<void> {
  try {
    const filePath = FILE_STORAGE_DIR + filename;
    const fileInfo = await FileSystem.getInfoAsync(filePath);
    if (fileInfo.exists) {
      await FileSystem.deleteAsync(filePath);
    }
  } catch (error) {
    console.error(`Erro ao deletar arquivo ${filename}:`, error);
    throw error;
  }
}
