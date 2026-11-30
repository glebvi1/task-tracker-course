// Vite отдаёт CSS-модули как объекты; плагин `typescript-plugin-css-modules` типизирует их
// точно, но для `tsc` нужен этот запасной вариант.
declare module "*.module.scss" {
  const classes: Record<string, string>;
  export default classes;
}

interface ImportMeta {
  readonly env: { readonly PROD: boolean };
}
