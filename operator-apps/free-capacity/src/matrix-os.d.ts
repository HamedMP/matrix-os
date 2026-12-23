interface MatrixOSBridge {
  proxyFetch(url: string): Promise<unknown>;
}

interface Window {
  MatrixOS?: MatrixOSBridge;
}

declare module "*.css";
