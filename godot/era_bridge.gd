# Автолоад живого взаимодействия с DSH.
#
# Поднимает TCP-сервер и принимает команды одной строкой JSON, отвечая так же.
# Протокол намеренно не знает о DSH: те же команды можно выставить через MCP,
# не переделывая игру (ТЗ §4.4).
#
# Ставится и снимается плагином автоматически; постоянных автолоадов нет.
#
# Команды:
#   ping        — проверка связи
#   screenshot  — сохранить кадр в PNG, вернуть путь
#   eval        — выполнить GDScript, вернуть значение
#   tree        — дерево сцены
#   node        — свойства узла
#   property    — прочитать или записать свойство узла
#   input       — нажатие клавиши или клик
#   quit        — корректно завершить игру
#
# Ответ всегда содержит `ok`; при ошибке — `error` с человеческой причиной.

extends Node

## Порт по умолчанию; переопределяется аргументом `--era-bridge-port=`.
const DEFAULT_PORT := 9090

## Предел ожидания одного кадра перед сохранением скриншота.
const SCREENSHOT_WAIT_FRAMES := 3

var _server: TCPServer = null
var _peers: Array[StreamPeerTCP] = []
var _buffers: Dictionary = {}
var _port := DEFAULT_PORT
var _frame := 0
var _shot_pending := 0
var _shot_path := ""


func _ready() -> void:
	# Порт из аргументов командной строки: после `--` движок отдаёт их как есть.
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--era-bridge-port="):
			_port = int(arg.split("=")[1])

	_server = TCPServer.new()
	var err := _server.listen(_port, "127.0.0.1")
	if err != OK:
		push_warning("[era] не удалось занять порт %d: %d" % [_port, err])
		_server = null
		return
	print("[era] мост слушает 127.0.0.1:%d" % _port)


func _process(_delta: float) -> void:
	_frame += 1
	_accept_peers()
	_read_peers()

	# Отложенный скриншот: ждём кадр, чтобы захватить готовую картинку.
	if _shot_pending > 0:
		_shot_pending -= 1
		if _shot_pending == 0:
			_finish_screenshot()


func _accept_peers() -> void:
	if _server == null:
		return
	while _server.is_connection_available():
		var peer := _server.take_connection()
		if peer == null:
			continue
		_peers.append(peer)
		_buffers[peer] = ""


func _read_peers() -> void:
	for peer in _peers.duplicate():
		if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			_drop_peer(peer)
			continue
		var available: int = peer.get_available_bytes()
		if available <= 0:
			continue
		var chunk: String = peer.get_utf8_string(available)
		var buffer: String = _buffers.get(peer, "") + chunk
		while true:
			var index := buffer.find("\n")
			if index == -1:
				break
			var line := buffer.substr(0, index).strip_edges()
			buffer = buffer.substr(index + 1)
			if line != "":
				_handle_line(peer, line)
		_buffers[peer] = buffer


func _drop_peer(peer: StreamPeerTCP) -> void:
	_buffers.erase(peer)
	_peers.erase(peer)


func _handle_line(peer: StreamPeerTCP, line: String) -> void:
	var parsed = JSON.parse_string(line)
	if typeof(parsed) != TYPE_DICTIONARY:
		_reply(peer, {"ok": false, "error": "команда не разобрана как JSON-объект"})
		return

	var command := str(parsed.get("cmd", ""))
	var response := _dispatch(command, parsed)

	# Ответ шлём сразу, кроме тех команд, что завершают игру.
	if command != "quit":
		_reply(peer, response)
	else:
		_reply(peer, response)
		get_tree().quit()


func _dispatch(command: String, payload: Dictionary) -> Dictionary:
	match command:
		"ping":
			return {"ok": true, "port": _port, "engine": Engine.get_version_info().get("string", "")}
		"screenshot":
			return _start_screenshot(payload)
		"eval":
			return _eval(payload)
		"tree":
			return _tree(payload)
		"node":
			return _node(payload)
		"property":
			return _property(payload)
		"input":
			return _send_input(payload)
		"quit":
			return {"ok": true, "bye": true}
		_:
			return {"ok": false, "error": "неизвестная команда: %s" % command}


func _reply(peer: StreamPeerTCP, payload: Dictionary) -> void:
	peer.put_data((JSON.stringify(payload) + "\n").to_utf8_buffer())


# --- скриншот ---------------------------------------------------------------

func _start_screenshot(payload: Dictionary) -> Dictionary:
	var path := str(payload.get("path", ""))
	if path == "":
		return {"ok": false, "error": "не указан path для сохранения кадра"}
	_shot_path = path
	_shot_pending = SCREENSHOT_WAIT_FRAMES
	return {"ok": true, "deferred": true, "path": path}


func _finish_screenshot() -> void:
	var image := get_viewport().get_texture().get_image()
	if image == null:
		_broadcast({"ok": false, "error": "не удалось получить кадр"})
		return
	var err := image.save_png(_shot_path)
	if err != OK:
		_broadcast({"ok": false, "error": "не удалось сохранить PNG: %d" % err})
		return
	_broadcast({
		"ok": true,
		"path": _shot_path,
		"width": image.get_width(),
		"height": image.get_height(),
	})


func _broadcast(payload: Dictionary) -> void:
	for peer in _peers.duplicate():
		if peer.get_status() == StreamPeerTCP.STATUS_CONNECTED:
			_reply(peer, payload)


# --- выполнение кода --------------------------------------------------------

func _eval(payload: Dictionary) -> Dictionary:
	var code := str(payload.get("code", ""))
	if code.strip_edges() == "":
		return {"ok": false, "error": "пустой code"}

	# Блок кода распознаём по признакам, которые выражением быть не могут:
	# перевод строки, объявление переменной, `return`, `if`/`for`/`while`.
	# Без этой проверки Expression разбирает `var n = ...` как обращение к
	# имени и падает уже на выполнении с невнятным «Invalid named index 'var'».
	if _looks_like_block(code):
		return _run_block(code)

	# Сначала пробуем как выражение: это безопаснее и не создаёт скрипт.
	var expression := Expression.new()
	var parse_error := expression.parse(code, ["self"])
	if parse_error == OK:
		var value = expression.execute([self], self, false)
		if expression.has_execute_failed():
			# Выражение не выполнилось — возможно, это всё-таки блок.
			return _run_block(code)
		return {"ok": true, "result": _describe(value), "kind": "expression"}

	return _run_block(code)


## Похож ли код на блок, а не на выражение.
func _looks_like_block(code: String) -> bool:
	if code.contains("\n"):
		return true
	var stripped := code.strip_edges()
	if stripped.begins_with("return ") or stripped == "return":
		return true
	for keyword in ["var ", "if ", "for ", "while ", "match ", "func ", "await "]:
		if stripped.begins_with(keyword):
			return true
	return false


func _run_block(code: String) -> Dictionary:
	var script := GDScript.new()
	# База — Node, а не RefCounted: иначе `get_tree()` не существует в базе,
	# и GDScript отказывается компилировать блок ещё до выполнения
	# («Function "get_tree()" not found in base self»). В блоке доступен и
	# `self` (автолоад), и `get_tree()`.
	script.source_code = "extends Node\nfunc run(ctx):\n%s\n" % _indent(code)
	var reload_error := script.reload()
	if reload_error != OK:
		return {"ok": false, "error": "код не скомпилирован: %d" % reload_error}
	var instance = script.new()
	if instance == null:
		return {"ok": false, "error": "не удалось создать экземпляр скрипта"}

	# Узел вне дерева не имеет `get_tree()` — вызов на нём молча вернул бы
	# null, и блок «работал» бы без результата. Поэтому на время вызова
	# добавляем экземпляр в дерево и убираем сразу после.
	add_child(instance)
	var value = instance.run(self)
	remove_child(instance)
	instance.free()
	return {"ok": true, "result": _describe(value), "kind": "script"}


func _indent(code: String) -> String:
	var lines := code.split("\n")
	var out: Array[String] = []
	for line in lines:
		out.append("\t" + line)
	return "\n".join(out)


## Приводит значение к тому, что переживёт JSON, и не раздувает ответ.
func _describe(value) -> Variant:
	match typeof(value):
		TYPE_NIL:
			return null
		TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING:
			return value
		TYPE_VECTOR2, TYPE_VECTOR3, TYPE_VECTOR2I, TYPE_VECTOR3I, TYPE_COLOR, TYPE_RECT2:
			return str(value)
		TYPE_ARRAY:
			var items: Array = []
			for item in value:
				if items.size() >= 200:
					items.append("…обрезано")
					break
				items.append(_describe(item))
			return items
		TYPE_DICTIONARY:
			var mapped := {}
			for key in value.keys():
				if mapped.size() >= 200:
					mapped["…"] = "обрезано"
					break
				mapped[str(key)] = _describe(value[key])
			return mapped
		TYPE_OBJECT:
			if value == null:
				return null
			if value is Node:
				return {"node": str(value.get_path()), "class": value.get_class()}
			return {"object": value.get_class()}
		_:
			return str(value)


# --- дерево и узлы ----------------------------------------------------------

func _tree(payload: Dictionary) -> Dictionary:
	var root := get_tree().root
	var depth_limit := int(payload.get("depth", 6))
	return {"ok": true, "tree": _describe_node(root, 0, depth_limit)}


func _describe_node(node: Node, depth: int, depth_limit: int) -> Dictionary:
	var children: Array = []
	if depth < depth_limit:
		for child in node.get_children():
			children.append(_describe_node(child, depth + 1, depth_limit))
	return {
		"name": node.name,
		"class": node.get_class(),
		"path": str(node.get_path()),
		"children": children,
	}


func _find_node(path: String) -> Node:
	if path == "":
		return null
	return get_tree().root.get_node_or_null(path)


func _node(payload: Dictionary) -> Dictionary:
	var path := str(payload.get("path", ""))
	var node := _find_node(path)
	if node == null:
		return {"ok": false, "error": "узел не найден: %s" % path}
	var properties := {}
	for property in node.get_property_list():
		if not (property.usage & PROPERTY_USAGE_EDITOR):
			continue
		var name := str(property.name)
		properties[name] = _describe(node.get(name))
	return {
		"ok": true,
		"name": node.name,
		"class": node.get_class(),
		"path": str(node.get_path()),
		"properties": properties,
	}


func _property(payload: Dictionary) -> Dictionary:
	var path := str(payload.get("path", ""))
	var node := _find_node(path)
	if node == null:
		return {"ok": false, "error": "узел не найден: %s" % path}
	var property := str(payload.get("property", ""))
	if property == "":
		return {"ok": false, "error": "не указано property"}

	if not payload.has("value"):
		return {"ok": true, "value": _describe(node.get(property))}

	var raw = payload.get("value")
	# Числа из JSON приходят как float: приводим к типу свойства, иначе
	# Vector2/Color получат неверный тип и присваивание молча не сработает.
	var current = node.get(property)
	if typeof(current) == TYPE_INT and typeof(raw) == TYPE_FLOAT:
		raw = int(raw)
	node.set(property, raw)
	return {"ok": true, "value": _describe(node.get(property))}


# --- ввод -------------------------------------------------------------------

## Имя намеренно не `_input`: так называется виртуальный метод Node
## с сигнатурой `(event: InputEvent)`, и совпадение имени ломает скрипт.
func _send_input(payload: Dictionary) -> Dictionary:
	var kind := str(payload.get("kind", "key"))
	if kind == "key":
		var key := str(payload.get("key", ""))
		if key == "":
			return {"ok": false, "error": "не указан key"}
		var event := InputEventKey.new()
		event.keycode = OS.find_keycode_from_string(key)
		event.physical_keycode = event.keycode
		event.pressed = bool(payload.get("pressed", true))
		Input.parse_input_event(event)
		return {"ok": true, "key": key}

	if kind == "click":
		var event := InputEventMouseButton.new()
		event.position = Vector2(float(payload.get("x", 0)), float(payload.get("y", 0)))
		event.button_index = MOUSE_BUTTON_LEFT
		event.pressed = true
		Input.parse_input_event(event)
		var release := event.duplicate()
		release.pressed = false
		Input.parse_input_event(release)
		return {"ok": true}

	return {"ok": false, "error": "неизвестный вид ввода: %s" % kind}
