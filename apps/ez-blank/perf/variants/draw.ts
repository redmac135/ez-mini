import type { DocLine } from '../../../../packages/editor/src/basic/live-document';
import { toEditorLine } from '../../../../packages/editor/src/basic/line-model';
import { renderEditorLine } from '../../../../packages/editor/src/basic/parser';
export const lineHtml = (line: DocLine) => renderEditorLine(toEditorLine(`line-${line.id}`, line.text, line.info));
