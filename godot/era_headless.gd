# Статические проверки проекта без запуска игры.
#
# Запускается так:
#   godot --headless --path <проект> --script era_headless.gd -- --era-mode=check
#
# Печатает одну строку JSON в stdout и завершается. Всё остальное, что движок
# пишет в вывод (предупреждения импорта и т. п.), остаётся рядом и помогает
# понять причину.
#
# Режимы:
#   check   — загрузить все сцены и ресурсы, сообщить о битых
#   scenes  — список сцен с числом узлов
#
# Зачем отдельный скрипт, а не только `--quit-after`: `--quit-after` показывает
# ошибки рантайма главной сцены, но ничего не говорит о сценах, которые в неё
# не входят, и о битых ссылках внутри них.

extends SceneTree

const SKIP_DIRS := [".git", ".godot", "addons", "node_modules", ".dsh-era"]


func _init() -> void:
	var mode := "check"
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--era-mode="):
			mode = arg.split("=")[1]

	var result: Dictionary
	if mode == "scenes":
		result = _list_scenes()
	else:
		result = _check_all()

	print("ERA_RESULT:" + JSON.stringify(result))
	quit(0 if result.get("ok", false) else 1)


func _check_all() -> Dictionary:
	var scenes := _collect(["tscn"])
	var resources := _collect(["tres", "res"])
	var broken: Array = []

	for path in scenes:
		var packed = load(path)
		if packed == null:
			broken.append({"path": path, "error": "сцена не загружена"})
			continue
		if packed is PackedScene:
			var instance = packed.instantiate()
			if instance == null:
				broken.append({"path": path, "error": "сцена не создаёт экземпляр"})
			else:
				instance.free()

	for path in resources:
		if load(path) == null:
			broken.append({"path": path, "error": "ресурс не загружен"})

	return {
		"ok": broken.is_empty(),
		"scenes": scenes.size(),
		"resources": resources.size(),
		"broken": broken,
	}


func _list_scenes() -> Dictionary:
	var scenes := _collect(["tscn"])
	var items: Array = []
	for path in scenes:
		var packed = load(path)
		var nodes := 0
		if packed is PackedScene:
			var instance = packed.instantiate()
			if instance != null:
				nodes = _count(instance)
				instance.free()
		items.append({"path": path, "nodes": nodes})
	return {"ok": true, "scenes": items}


func _count(node: Node) -> int:
	var total := 1
	for child in node.get_children():
		total += _count(child)
	return total


## Собирает файлы с указанными расширениями, пропуская служебные каталоги.
func _collect(extensions: Array) -> Array:
	var found: Array = []
	_walk("res://", extensions, found)
	found.sort()
	return found


func _walk(dir_path: String, extensions: Array, found: Array) -> void:
	var dir := DirAccess.open(dir_path)
	if dir == null:
		return
	dir.list_dir_begin()
	var name := dir.get_next()
	while name != "":
		if name.begins_with(".") and name != ".":
			name = dir.get_next()
			continue
		var full := dir_path.path_join(name) if dir_path != "res://" else "res://" + name
		if dir.current_is_dir():
			if not SKIP_DIRS.has(name):
				_walk(full, extensions, found)
		else:
			var extension := name.get_extension().to_lower()
			if extensions.has(extension):
				found.append(full)
		name = dir.get_next()
	dir.list_dir_end()
