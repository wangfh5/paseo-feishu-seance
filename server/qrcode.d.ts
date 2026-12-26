// The one call used. @types/qrcode would pull in all of Node's types.
declare module "qrcode" {
  const qrcode: {
    /** A PNG as a data URL. */
    toDataURL(text: string, options: { errorCorrectionLevel: "L"; scale: number }): Promise<string>;
  };
  export default qrcode;
}
