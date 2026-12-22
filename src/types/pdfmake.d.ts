/*
Simulador Agroflorestal Regenera (SAR)
Copyright (C) 2026  Lucas Marques and Regenera Mata Atlântica

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

You should have received a copy of the GNU General Public License
along with this program. If not, see <https://www.gnu.org/licenses>.
*/

declare module "pdfmake/build/pdfmake" {
  export interface ContentNode {
    text?: string | ContentNode[];
    style?: string;
    bold?: boolean;
    italics?: boolean;
    fontSize?: number;
    color?: string;
    alignment?: "left" | "center" | "right" | "justify";
    margin?: number | [number, number, number, number];
    width?: number;
    height?: number;
    columns?: ContentNode[];
    stack?: ContentNode[];
    table?: {
      headerRows?: number;
      widths?: (number | string)[];
      body: ContentNode[][];
    };
    svg?: string;
    image?: string | { url: string };
    canvas?: ContentNode[];
    absolute?: { x: number; y: number };
    pageBreak?: "before" | "after";
    unbreakable?: boolean;
    [key: string]: any;
  }

  export interface TDocumentDefinitions {
    content: ContentNode | ContentNode[];
    pageSize?: string | { width: number; height: number };
    pageMargins?: number | [number, number, number, number];
    defaultStyle?: Record<string, any>;
    styles?: Record<string, Record<string, any>>;
    footer?: (currentPage: number, pageCount: number) => ContentNode;
    header?: (currentPage: number, pageCount: number) => ContentNode;
    [key: string]: any;
  }

  export interface PdfMake {
    createPdf(
      doc: TDocumentDefinitions,
      tableLayouts?: unknown,
      fonts?: unknown,
      vfs?: Record<string, string>,
    ): {
      download(filename?: string): void;
      print(): void;
    };
  }

  const pdfMake: PdfMake;

  export default pdfMake;
}

declare module "pdfmake/build/vfs_fonts" {
  const vfs: Record<string, string>;

  export default vfs;
}
