// Тексты-инструкции для ИИ.

// Замечание игрока к предыдущему ответу. Для чата с одним ответом инструкция
// идёт последним сообщением пользователя, а старый ответ — перед ней.
export function regenInstruction(note) {
  const remark = String(note ?? '').trim();
  if (!remark) return '';
  return [
    'Перегенерируй свой предыдущий ответ на основании замечания игрока.',
    '',
    'Замечание игрока:',
    remark,
    '',
    'Верни только новый ответ целиком. Не пересказывай замечание и не поясняй, что это регенерация.',
  ].join('\n');
}

// Для шага цепочки: контекст кладётся в системную часть, чтобы шаг не терял
// свою основную роль (например, «составь черновик» или «нарисуй картинку»).
export function regenContext(note, oldAnswer) {
  const instruction = regenInstruction(note);
  if (!instruction) return '';
  const prev = String(oldAnswer ?? '').trim();
  return [prev ? `### Предыдущий ответ ИИ (его нужно переработать)\n${prev}` : '', `### Задача\n${instruction}`]
    .filter(Boolean)
    .join('\n\n');
}
