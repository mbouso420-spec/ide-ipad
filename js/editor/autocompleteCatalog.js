import { getPathExtension, normalizeLanguageId, normalizeSlashPath } from "./languageConfig.js";

/**
 * Diccionario de vocabulario y funciones estándar por lenguaje para autocompletado instantáneo.
 */
const LANGUAGE_COMPLETIONS = {
  c: [
    { label: "printf", detail: "stdio.h · imprimir con formato", type: "function" },
    { label: "fprintf", detail: "stdio.h · imprimir en stream", type: "function" },
    { label: "sprintf", detail: "stdio.h · formatear en cadena", type: "function" },
    { label: "snprintf", detail: "stdio.h · formatear seguro con límite", type: "function" },
    { label: "scanf", detail: "stdio.h · leer entrada con formato", type: "function" },
    { label: "fscanf", detail: "stdio.h · leer desde archivo", type: "function" },
    { label: "sscanf", detail: "stdio.h · leer desde cadena", type: "function" },
    { label: "putchar", detail: "stdio.h · escribir carácter", type: "function" },
    { label: "getchar", detail: "stdio.h · leer carácter", type: "function" },
    { label: "puts", detail: "stdio.h · imprimir línea", type: "function" },
    { label: "fgets", detail: "stdio.h · leer línea segura", type: "function" },
    { label: "fopen", detail: "stdio.h · abrir archivo", type: "function" },
    { label: "fclose", detail: "stdio.h · cerrar archivo", type: "function" },
    { label: "fread", detail: "stdio.h · leer bloque binario", type: "function" },
    { label: "fwrite", detail: "stdio.h · escribir bloque binario", type: "function" },
    { label: "fseek", detail: "stdio.h · mover puntero de archivo", type: "function" },
    { label: "ftell", detail: "stdio.h · posición actual en archivo", type: "function" },
    { label: "fflush", detail: "stdio.h · vaciar buffer de salida", type: "function" },
    { label: "malloc", detail: "stdlib.h · reservar memoria dinámica", type: "function" },
    { label: "calloc", detail: "stdlib.h · reservar e inicializar en cero", type: "function" },
    { label: "realloc", detail: "stdlib.h · redimensionar memoria", type: "function" },
    { label: "free", detail: "stdlib.h · liberar memoria dinámica", type: "function" },
    { label: "memcpy", detail: "string.h · copiar bloque de memoria", type: "function" },
    { label: "memmove", detail: "string.h · mover bloque de memoria", type: "function" },
    { label: "memset", detail: "string.h · rellenar bloque de memoria", type: "function" },
    { label: "memcmp", detail: "string.h · comparar bloques de memoria", type: "function" },
    { label: "strlen", detail: "string.h · longitud de cadena", type: "function" },
    { label: "strcpy", detail: "string.h · copiar cadena", type: "function" },
    { label: "strncpy", detail: "string.h · copiar cadena con límite", type: "function" },
    { label: "strcat", detail: "string.h · concatenar cadena", type: "function" },
    { label: "strncat", detail: "string.h · concatenar con límite", type: "function" },
    { label: "strcmp", detail: "string.h · comparar cadenas", type: "function" },
    { label: "strncmp", detail: "string.h · comparar n caracteres", type: "function" },
    { label: "strchr", detail: "string.h · buscar carácter en cadena", type: "function" },
    { label: "strstr", detail: "string.h · buscar subcadena", type: "function" },
    { label: "atoi", detail: "stdlib.h · convertir cadena a int", type: "function" },
    { label: "atof", detail: "stdlib.h · convertir cadena a double", type: "function" },
    { label: "strtol", detail: "stdlib.h · convertir cadena a long", type: "function" },
    { label: "qsort", detail: "stdlib.h · ordenar arreglo (quicksort)", type: "function" },
    { label: "bsearch", detail: "stdlib.h · búsqueda binaria", type: "function" },
    { label: "exit", detail: "stdlib.h · terminar programa", type: "function" },
    { label: "abort", detail: "stdlib.h · abortar ejecución", type: "function" },
    { label: "assert", detail: "assert.h · verificar condición", type: "function" },
    { label: "sizeof", detail: "operador C · tamaño en bytes", type: "keyword" },
    { label: "typedef", detail: "palabra clave · alias de tipo", type: "keyword" },
    { label: "struct", detail: "palabra clave · estructura de datos", type: "keyword" },
    { label: "union", detail: "palabra clave · unión de datos", type: "keyword" },
    { label: "enum", detail: "palabra clave · enumeración", type: "keyword" },
    { label: "return", detail: "palabra clave · retornar valor", type: "keyword" },
    { label: "switch", detail: "palabra clave · selección múltiple", type: "keyword" },
    { label: "case", detail: "palabra clave · rama de switch", type: "keyword" },
    { label: "default", detail: "palabra clave · caso por defecto", type: "keyword" },
    { label: "break", detail: "palabra clave · salir de bloque/bucle", type: "keyword" },
    { label: "continue", detail: "palabra clave · siguiente iteración", type: "keyword" },
    { label: "while", detail: "palabra clave · bucle condicional", type: "keyword" },
    { label: "for", detail: "palabra clave · bucle iterativo", type: "keyword" },
    { label: "static", detail: "palabra clave · alcance estático", type: "keyword" },
    { label: "extern", detail: "palabra clave · símbolo externo", type: "keyword" },
    { label: "const", detail: "palabra clave · valor constante", type: "keyword" },
    { label: "volatile", detail: "palabra clave · variable volátil", type: "keyword" },
    { label: "unsigned", detail: "tipo C · entero sin signo", type: "type" },
    { label: "signed", detail: "tipo C · entero con signo", type: "type" },
    { label: "int", detail: "tipo C · entero", type: "type" },
    { label: "char", detail: "tipo C · carácter / byte", type: "type" },
    { label: "float", detail: "tipo C · punto flotante simple", type: "type" },
    { label: "double", detail: "tipo C · punto flotante doble", type: "type" },
    { label: "void", detail: "tipo C · sin valor / puntero genérico", type: "type" },
    { label: "bool", detail: "stdbool.h · booleano", type: "type" },
    { label: "size_t", detail: "stddef.h · tamaño sin signo", type: "type" },
    { label: "uint8_t", detail: "stdint.h · entero 8 bits sin signo", type: "type" },
    { label: "uint16_t", detail: "stdint.h · entero 16 bits sin signo", type: "type" },
    { label: "uint32_t", detail: "stdint.h · entero 32 bits sin signo", type: "type" },
    { label: "uint64_t", detail: "stdint.h · entero 64 bits sin signo", type: "type" },
    { label: "int32_t", detail: "stdint.h · entero 32 bits con signo", type: "type" },
    { label: "int64_t", detail: "stdint.h · entero 64 bits con signo", type: "type" },
    { label: "NULL", detail: "stddef.h · puntero nulo", type: "constant" },
    { label: "EOF", detail: "stdio.h · fin de archivo", type: "constant" },
    { label: "stdin", detail: "stdio.h · entrada estándar", type: "constant" },
    { label: "stdout", detail: "stdio.h · salida estándar", type: "constant" },
    { label: "stderr", detail: "stdio.h · salida de error", type: "constant" },
    { label: "#include <stdio.h>", detail: "directiva · entrada/salida estándar", type: "keyword" },
    { label: "#include <stdlib.h>", detail: "directiva · memoria y utilidades", type: "keyword" },
    { label: "#include <string.h>", detail: "directiva · funciones de cadenas", type: "keyword" },
    { label: "#include <stdbool.h>", detail: "directiva · tipo bool", type: "keyword" },
    { label: "#include <math.h>", detail: "directiva · funciones matemáticas", type: "keyword" },
    { label: "#define", detail: "directiva · definir macro", type: "keyword" }
  ],
  cpp: [
    { label: "std::cout", detail: "iostream · flujo de salida estándar", type: "variable" },
    { label: "std::cin", detail: "iostream · flujo de entrada estándar", type: "variable" },
    { label: "std::endl", detail: "iostream · salto de línea y flush", type: "function" },
    { label: "std::cerr", detail: "iostream · salida de errores", type: "variable" },
    { label: "std::string", detail: "string · cadena dinámica C++", type: "type" },
    { label: "std::vector", detail: "vector · arreglo dinámico STL", type: "type" },
    { label: "std::map", detail: "map · diccionario ordenado STL", type: "type" },
    { label: "std::unordered_map", detail: "unordered_map · tabla hash STL", type: "type" },
    { label: "std::set", detail: "set · conjunto ordenado STL", type: "type" },
    { label: "std::pair", detail: "utility · par de valores", type: "type" },
    { label: "std::unique_ptr", detail: "memory · puntero único inteligente", type: "type" },
    { label: "std::shared_ptr", detail: "memory · puntero compartido", type: "type" },
    { label: "std::make_unique", detail: "memory · construir unique_ptr", type: "function" },
    { label: "std::make_shared", detail: "memory · construir shared_ptr", type: "function" },
    { label: "std::sort", detail: "algorithm · ordenar rango", type: "function" },
    { label: "std::find", detail: "algorithm · buscar en rango", type: "function" },
    { label: "std::max", detail: "algorithm · valor máximo", type: "function" },
    { label: "std::min", detail: "algorithm · valor mínimo", type: "function" },
    { label: "std::move", detail: "utility · semántica de movimiento", type: "function" },
    { label: "push_back", detail: "STL · agregar elemento al final", type: "function" },
    { label: "emplace_back", detail: "STL · construir elemento al final", type: "function" },
    { label: "pop_back", detail: "STL · quitar último elemento", type: "function" },
    { label: "namespace", detail: "C++ · espacio de nombres", type: "keyword" },
    { label: "using namespace std;", detail: "C++ · importar espacio std", type: "keyword" },
    { label: "template", detail: "C++ · plantilla genérica", type: "keyword" },
    { label: "typename", detail: "C++ · parámetro de tipo", type: "keyword" },
    { label: "class", detail: "C++ · declaración de clase", type: "keyword" },
    { label: "public", detail: "C++ · acceso público", type: "keyword" },
    { label: "private", detail: "C++ · acceso privado", type: "keyword" },
    { label: "protected", detail: "C++ · acceso protegido", type: "keyword" },
    { label: "virtual", detail: "C++ · método polimórfico", type: "keyword" },
    { label: "override", detail: "C++ · sobrescribir método virtual", type: "keyword" },
    { label: "constexpr", detail: "C++ · evaluación en compilación", type: "keyword" },
    { label: "nullptr", detail: "C++ · puntero nulo tipado", type: "constant" },
    { label: "auto", detail: "C++ · deducción automática de tipo", type: "keyword" },
    { label: "#include <iostream>", detail: "directiva · entrada/salida C++", type: "keyword" },
    { label: "#include <vector>", detail: "directiva · contenedor std::vector", type: "keyword" },
    { label: "#include <string>", detail: "directiva · cadena std::string", type: "keyword" },
    { label: "#include <algorithm>", detail: "directiva · algoritmos STL", type: "keyword" }
  ],
  python: [
    { label: "print", detail: "built-in · mostrar en consola", type: "function" },
    { label: "input", detail: "built-in · leer línea del usuario", type: "function" },
    { label: "range", detail: "built-in · secuencia numérica", type: "function" },
    { label: "len", detail: "built-in · longitud de colección", type: "function" },
    { label: "enumerate", detail: "built-in · iterar con índice y valor", type: "function" },
    { label: "zip", detail: "built-in · combinar iterables", type: "function" },
    { label: "sorted", detail: "built-in · devolver lista ordenada", type: "function" },
    { label: "isinstance", detail: "built-in · comprobar tipo de objeto", type: "function" },
    { label: "sum", detail: "built-in · sumar elementos", type: "function" },
    { label: "min", detail: "built-in · valor mínimo", type: "function" },
    { label: "max", detail: "built-in · valor máximo", type: "function" },
    { label: "abs", detail: "built-in · valor absoluto", type: "function" },
    { label: "round", detail: "built-in · redondear número", type: "function" },
    { label: "open", detail: "built-in · abrir archivo", type: "function" },
    { label: "list", detail: "tipo · lista mutable", type: "type" },
    { label: "dict", detail: "tipo · diccionario clave-valor", type: "type" },
    { label: "set", detail: "tipo · conjunto único", type: "type" },
    { label: "tuple", detail: "tipo · tupla inmutable", type: "type" },
    { label: "int", detail: "tipo · entero", type: "type" },
    { label: "float", detail: "tipo · punto flotante", type: "type" },
    { label: "str", detail: "tipo · cadena de texto", type: "type" },
    { label: "bool", detail: "tipo · booleano", type: "type" },
    { label: "def", detail: "palabra clave · definir función", type: "keyword" },
    { label: "return", detail: "palabra clave · devolver resultado", type: "keyword" },
    { label: "class", detail: "palabra clave · definir clase", type: "keyword" },
    { label: "import", detail: "palabra clave · importar módulo", type: "keyword" },
    { label: "from", detail: "palabra clave · importar desde módulo", type: "keyword" },
    { label: "elif", detail: "palabra clave · condición alternativa", type: "keyword" },
    { label: "else", detail: "palabra clave · rama sino", type: "keyword" },
    { label: "while", detail: "palabra clave · bucle condicional", type: "keyword" },
    { label: "for", detail: "palabra clave · bucle sobre iterable", type: "keyword" },
    { label: "break", detail: "palabra clave · terminar bucle", type: "keyword" },
    { label: "continue", detail: "palabra clave · saltar iteración", type: "keyword" },
    { label: "pass", detail: "palabra clave · bloque vacío", type: "keyword" },
    { label: "try", detail: "palabra clave · capturar excepciones", type: "keyword" },
    { label: "except", detail: "palabra clave · manejar excepción", type: "keyword" },
    { label: "finally", detail: "palabra clave · bloque de cierre", type: "keyword" },
    { label: "raise", detail: "palabra clave · lanzar excepción", type: "keyword" },
    { label: "with", detail: "palabra clave · gestor de contexto", type: "keyword" },
    { label: "lambda", detail: "palabra clave · función anónima", type: "keyword" },
    { label: "yield", detail: "palabra clave · generador", type: "keyword" },
    { label: "async", detail: "palabra clave · corrutina asíncrona", type: "keyword" },
    { label: "await", detail: "palabra clave · esperar corrutina", type: "keyword" },
    { label: "True", detail: "constante · verdadero", type: "constant" },
    { label: "False", detail: "constante · falso", type: "constant" },
    { label: "None", detail: "constante · valor nulo", type: "constant" },
    { label: "__init__", detail: "método · constructor de clase", type: "function" },
    { label: "append", detail: "list · agregar al final", type: "function" },
    { label: "split", detail: "str · dividir en lista", type: "function" },
    { label: "join", detail: "str · unir iterable en cadena", type: "function" },
    { label: "strip", detail: "str · quitar espacios extremos", type: "function" },
    { label: "replace", detail: "str · reemplazar subcadena", type: "function" }
  ],
  js: [
    { label: "console.log", detail: "consola · imprimir mensaje", type: "function" },
    { label: "console.error", detail: "consola · imprimir error", type: "function" },
    { label: "console.warn", detail: "consola · imprimir advertencia", type: "function" },
    { label: "function", detail: "JS · declarar función", type: "keyword" },
    { label: "const", detail: "JS · constante de bloque", type: "keyword" },
    { label: "let", detail: "JS · variable de bloque", type: "keyword" },
    { label: "return", detail: "JS · retornar valor", type: "keyword" },
    { label: "async", detail: "JS · función asíncrona", type: "keyword" },
    { label: "await", detail: "JS · esperar promesa", type: "keyword" },
    { label: "Promise", detail: "JS · operación asíncrona", type: "type" },
    { label: "fetch", detail: "Web API · petición HTTP", type: "function" },
    { label: "setTimeout", detail: "Web API · temporizador diferido", type: "function" },
    { label: "clearTimeout", detail: "Web API · cancelar temporizador", type: "function" },
    { label: "setInterval", detail: "Web API · intervalo periódico", type: "function" },
    { label: "requestAnimationFrame", detail: "Web API · cuadro de animación", type: "function" },
    { label: "document.getElementById", detail: "DOM · buscar elemento por ID", type: "function" },
    { label: "document.querySelector", detail: "DOM · buscar primer selector CSS", type: "function" },
    { label: "document.querySelectorAll", detail: "DOM · buscar todos por selector", type: "function" },
    { label: "document.createElement", detail: "DOM · crear nodo HTML", type: "function" },
    { label: "addEventListener", detail: "DOM · escuchar evento", type: "function" },
    { label: "removeEventListener", detail: "DOM · quitar oyente de evento", type: "function" },
    { label: "JSON.stringify", detail: "JSON · serializar objeto a texto", type: "function" },
    { label: "JSON.parse", detail: "JSON · convertir texto a objeto", type: "function" },
    { label: "Object.keys", detail: "Object · arreglo de claves", type: "function" },
    { label: "Object.values", detail: "Object · arreglo de valores", type: "function" },
    { label: "Object.entries", detail: "Object · pares [clave, valor]", type: "function" },
    { label: "Array.isArray", detail: "Array · verificar si es arreglo", type: "function" },
    { label: "Array.from", detail: "Array · crear desde iterable", type: "function" },
    { label: "forEach", detail: "Array · recorrer elementos", type: "function" },
    { label: "map", detail: "Array · transformar elementos", type: "function" },
    { label: "filter", detail: "Array · filtrar elementos", type: "function" },
    { label: "reduce", detail: "Array · acumular en un valor", type: "function" },
    { label: "find", detail: "Array · buscar primer coincidente", type: "function" },
    { label: "includes", detail: "Array/String · comprobar existencia", type: "function" },
    { label: "export", detail: "ESM · exportar módulo", type: "keyword" },
    { label: "import", detail: "ESM · importar módulo", type: "keyword" },
    { label: "default", detail: "JS · exportación/rama por defecto", type: "keyword" },
    { label: "class", detail: "JS · declarar clase", type: "keyword" },
    { label: "constructor", detail: "JS · inicializador de instancia", type: "function" },
    { label: "extends", detail: "JS · heredar de clase", type: "keyword" },
    { label: "typeof", detail: "JS · consultar tipo primitivo", type: "keyword" },
    { label: "instanceof", detail: "JS · verificar prototipo", type: "keyword" },
    { label: "try", detail: "JS · bloque seguro", type: "keyword" },
    { label: "catch", detail: "JS · capturar error", type: "keyword" },
    { label: "finally", detail: "JS · ejecutar siempre al final", type: "keyword" },
    { label: "throw", detail: "JS · lanzar excepción", type: "keyword" },
    { label: "switch", detail: "JS · condicional múltiple", type: "keyword" }
  ],
  ts: [
    { label: "interface", detail: "TS · contrato de tipo", type: "keyword" },
    { label: "type", detail: "TS · alias de tipo", type: "keyword" },
    { label: "readonly", detail: "TS · propiedad inmutable", type: "keyword" },
    { label: "implements", detail: "TS · implementar interfaz", type: "keyword" },
    { label: "private", detail: "TS · miembro privado", type: "keyword" },
    { label: "public", detail: "TS · miembro público", type: "keyword" },
    { label: "protected", detail: "TS · miembro protegido", type: "keyword" },
    { label: "unknown", detail: "TS · tipo seguro desconocido", type: "type" },
    { label: "never", detail: "TS · tipo sin retorno", type: "type" },
    { label: "Record", detail: "TS · mapa tipado Record<K, V>", type: "type" },
    { label: "Partial", detail: "TS · propiedades opcionales", type: "type" }
  ],
  html: [
    { label: "<!DOCTYPE html>", detail: "HTML5 · declaración de documento", type: "keyword" },
    { label: "header", detail: "HTML · encabezado semántico", type: "tag" },
    { label: "nav", detail: "HTML · barra de navegación", type: "tag" },
    { label: "main", detail: "HTML · contenido principal", type: "tag" },
    { label: "section", detail: "HTML · sección temática", type: "tag" },
    { label: "article", detail: "HTML · artículo independiente", type: "tag" },
    { label: "aside", detail: "HTML · panel complementario", type: "tag" },
    { label: "footer", detail: "HTML · pie de página", type: "tag" },
    { label: "button", detail: "HTML · botón interactivo", type: "tag" },
    { label: "input", detail: "HTML · campo de entrada", type: "tag" },
    { label: "textarea", detail: "HTML · área de texto multilínea", type: "tag" },
    { label: "select", detail: "HTML · lista desplegable", type: "tag" },
    { label: "option", detail: "HTML · opción de lista", type: "tag" },
    { label: "dialog", detail: "HTML · ventana modal nativa", type: "tag" },
    { label: "canvas", detail: "HTML · lienzo gráfico 2D/WebGL", type: "tag" },
    { label: "script", detail: "HTML · bloque o módulo JS", type: "tag" },
    { label: "stylesheet", detail: "HTML · hoja de estilos", type: "constant" },
    { label: "placeholder", detail: "atributo · texto de ayuda", type: "property" },
    { label: "aria-label", detail: "accesibilidad · etiqueta lectora", type: "property" }
  ],
  css: [
    { label: "display", detail: "CSS · modelo de caja (flex, grid…)", type: "property" },
    { label: "position", detail: "CSS · posicionamiento", type: "property" },
    { label: "justify-content", detail: "Flex/Grid · alineación eje principal", type: "property" },
    { label: "align-items", detail: "Flex/Grid · alineación eje transversal", type: "property" },
    { label: "flex-direction", detail: "Flex · dirección de fila o columna", type: "property" },
    { label: "grid-template-columns", detail: "Grid · definición de columnas", type: "property" },
    { label: "background-color", detail: "CSS · color de fondo", type: "property" },
    { label: "border-radius", detail: "CSS · redondeo de esquinas", type: "property" },
    { label: "box-shadow", detail: "CSS · sombra de contenedor", type: "property" },
    { label: "transition", detail: "CSS · transición animada", type: "property" },
    { label: "transform", detail: "CSS · transformación geométrica", type: "property" },
    { label: "overflow", detail: "CSS · control de desborde", type: "property" },
    { label: "font-family", detail: "CSS · familia tipográfica", type: "property" },
    { label: "font-size", detail: "CSS · tamaño de fuente", type: "property" },
    { label: "font-weight", detail: "CSS · grosor de fuente", type: "property" },
    { label: "line-height", detail: "CSS · altura de línea", type: "property" },
    { label: "pointer-events", detail: "CSS · interacción de puntero", type: "property" },
    { label: "user-select", detail: "CSS · selección de texto", type: "property" },
    { label: "minmax", detail: "CSS Grid · rango mínimo y máximo", type: "function" },
    { label: "clamp", detail: "CSS · valor fluido acotado", type: "function" },
    { label: "@media", detail: "CSS · consulta de medios responsiva", type: "keyword" }
  ],
  sql: [
    { label: "SELECT", detail: "SQL · consultar columnas", type: "keyword" },
    { label: "FROM", detail: "SQL · tabla de origen", type: "keyword" },
    { label: "WHERE", detail: "SQL · filtrar filas", type: "keyword" },
    { label: "INSERT INTO", detail: "SQL · insertar registros", type: "keyword" },
    { label: "VALUES", detail: "SQL · valores a insertar", type: "keyword" },
    { label: "UPDATE", detail: "SQL · actualizar registros", type: "keyword" },
    { label: "DELETE FROM", detail: "SQL · eliminar registros", type: "keyword" },
    { label: "CREATE TABLE", detail: "SQL · crear tabla", type: "keyword" },
    { label: "ALTER TABLE", detail: "SQL · modificar estructura", type: "keyword" },
    { label: "DROP TABLE", detail: "SQL · eliminar tabla", type: "keyword" },
    { label: "PRIMARY KEY", detail: "SQL · clave primaria", type: "keyword" },
    { label: "FOREIGN KEY", detail: "SQL · clave foránea", type: "keyword" },
    { label: "REFERENCES", detail: "SQL · tabla referenciada", type: "keyword" },
    { label: "AUTOINCREMENT", detail: "SQLite · incremento automático", type: "keyword" },
    { label: "INNER JOIN", detail: "SQL · unión interna", type: "keyword" },
    { label: "LEFT JOIN", detail: "SQL · unión izquierda", type: "keyword" },
    { label: "GROUP BY", detail: "SQL · agrupar resultados", type: "keyword" },
    { label: "HAVING", detail: "SQL · filtrar grupos", type: "keyword" },
    { label: "ORDER BY", detail: "SQL · ordenar filas", type: "keyword" },
    { label: "LIMIT", detail: "SQL · cantidad máxima de filas", type: "keyword" },
    { label: "OFFSET", detail: "SQL · desplazamiento de paginación", type: "keyword" },
    { label: "DISTINCT", detail: "SQL · valores sin duplicados", type: "keyword" },
    { label: "COUNT", detail: "SQL · contar registros", type: "function" },
    { label: "COALESCE", detail: "SQL · primer valor no nulo", type: "function" },
    { label: "INTEGER", detail: "SQL · tipo entero", type: "type" },
    { label: "VARCHAR", detail: "SQL · texto longitud variable", type: "type" }
  ],
  rust: [
    { label: "println!", detail: "macro Rust · imprimir con salto", type: "function" },
    { label: "eprintln!", detail: "macro Rust · imprimir en stderr", type: "function" },
    { label: "format!", detail: "macro Rust · formatear String", type: "function" },
    { label: "vec!", detail: "macro Rust · inicializar vector", type: "function" },
    { label: "assert_eq!", detail: "macro Rust · verificar igualdad", type: "function" },
    { label: "panic!", detail: "macro Rust · detener con error", type: "function" },
    { label: "fn", detail: "Rust · declarar función", type: "keyword" },
    { label: "let", detail: "Rust · declarar enlace inmutable", type: "keyword" },
    { label: "mut", detail: "Rust · mutabilidad explícita", type: "keyword" },
    { label: "pub", detail: "Rust · visibilidad pública", type: "keyword" },
    { label: "use", detail: "Rust · importar módulo o ítem", type: "keyword" },
    { label: "mod", detail: "Rust · declarar módulo", type: "keyword" },
    { label: "struct", detail: "Rust · definir estructura", type: "keyword" },
    { label: "enum", detail: "Rust · tipo algebraico", type: "keyword" },
    { label: "impl", detail: "Rust · bloque de implementación", type: "keyword" },
    { label: "trait", detail: "Rust · interfaz de comportamiento", type: "keyword" },
    { label: "match", detail: "Rust · coincidencia de patrones", type: "keyword" },
    { label: "async", detail: "Rust · función asíncrona", type: "keyword" },
    { label: "await", detail: "Rust · esperar Future", type: "keyword" },
    { label: "loop", detail: "Rust · bucle infinito explícito", type: "keyword" },
    { label: "Option", detail: "std · valor opcional Some/None", type: "type" },
    { label: "Result", detail: "std · resultado Ok/Err", type: "type" },
    { label: "String", detail: "std · cadena en heap", type: "type" },
    { label: "Vec", detail: "std · vector dinámico", type: "type" },
    { label: "HashMap", detail: "std::collections · tabla hash", type: "type" },
    { label: "unwrap", detail: "Result/Option · extraer valor", type: "function" },
    { label: "expect", detail: "Result/Option · extraer con mensaje", type: "function" },
    { label: "clone", detail: "Clone · clonar valor", type: "function" },
    { label: "collect", detail: "Iterator · recoger en colección", type: "function" },
    { label: "return", detail: "Rust · retornar valor", type: "keyword" }
  ],
  go: [
    { label: "fmt.Println", detail: "fmt · imprimir línea", type: "function" },
    { label: "fmt.Printf", detail: "fmt · imprimir con formato", type: "function" },
    { label: "fmt.Sprintf", detail: "fmt · formatear cadena", type: "function" },
    { label: "fmt.Errorf", detail: "fmt · crear error formateado", type: "function" },
    { label: "package", detail: "Go · declarar paquete", type: "keyword" },
    { label: "import", detail: "Go · importar paquetes", type: "keyword" },
    { label: "func", detail: "Go · declarar función", type: "keyword" },
    { label: "type", detail: "Go · definir tipo o struct", type: "keyword" },
    { label: "var", detail: "Go · declarar variable", type: "keyword" },
    { label: "const", detail: "Go · declarar constante", type: "keyword" },
    { label: "return", detail: "Go · retornar valores", type: "keyword" },
    { label: "struct", detail: "Go · definir estructura", type: "keyword" },
    { label: "interface", detail: "Go · definir interfaz", type: "keyword" },
    { label: "defer", detail: "Go · posponer hasta el cierre", type: "keyword" },
    { label: "range", detail: "Go · iterar colección", type: "keyword" },
    { label: "select", detail: "Go · multiplexar canales", type: "keyword" },
    { label: "chan", detail: "Go · canal concurrente", type: "keyword" },
    { label: "map", detail: "Go · mapa clave-valor", type: "type" },
    { label: "error", detail: "Go · interfaz de error", type: "type" },
    { label: "string", detail: "Go · cadena UTF-8", type: "type" },
    { label: "append", detail: "built-in · agregar a slice", type: "function" },
    { label: "make", detail: "built-in · inicializar slice/map/chan", type: "function" },
    { label: "len", detail: "built-in · longitud de colección", type: "function" },
    { label: "cap", detail: "built-in · capacidad de slice/chan", type: "function" },
    { label: "panic", detail: "built-in · lanzar pánico", type: "function" },
    { label: "recover", detail: "built-in · recuperar pánico en defer", type: "function" }
  ],
  java: [
    { label: "System.out.println", detail: "Java · imprimir línea en consola", type: "function" },
    { label: "System.out.printf", detail: "Java · imprimir con formato", type: "function" },
    { label: "System.err.println", detail: "Java · imprimir en stderr", type: "function" },
    { label: "public", detail: "Java · visibilidad pública", type: "keyword" },
    { label: "private", detail: "Java · visibilidad privada", type: "keyword" },
    { label: "protected", detail: "Java · visibilidad protegida", type: "keyword" },
    { label: "class", detail: "Java · declarar clase", type: "keyword" },
    { label: "interface", detail: "Java · declarar interfaz", type: "keyword" },
    { label: "record", detail: "Java · clase inmutable de datos", type: "keyword" },
    { label: "extends", detail: "Java · heredar de clase", type: "keyword" },
    { label: "implements", detail: "Java · implementar interfaz", type: "keyword" },
    { label: "static", detail: "Java · miembro de clase", type: "keyword" },
    { label: "final", detail: "Java · constante / no sobrescribible", type: "keyword" },
    { label: "abstract", detail: "Java · clase o método abstracto", type: "keyword" },
    { label: "throws", detail: "Java · declarar excepciones lanzadas", type: "keyword" },
    { label: "return", detail: "Java · retornar valor", type: "keyword" },
    { label: "Override", detail: "anotación · sobrescritura verificada", type: "keyword" },
    { label: "String", detail: "java.lang · cadena de texto", type: "type" },
    { label: "StringBuilder", detail: "java.lang · constructor mutable de texto", type: "type" },
    { label: "ArrayList", detail: "java.util · lista dinámica", type: "type" },
    { label: "HashMap", detail: "java.util · mapa hash", type: "type" },
    { label: "List", detail: "java.util · interfaz de lista", type: "type" },
    { label: "Map", detail: "java.util · interfaz de mapa", type: "type" },
    { label: "Optional", detail: "java.util · valor opcional seguro", type: "type" },
    { label: "Arrays.asList", detail: "java.util · lista desde arreglo", type: "function" },
    { label: "stream", detail: "Collection · flujo funcional Stream", type: "function" }
  ],
  csharp: [
    { label: "Console.WriteLine", detail: "System · imprimir línea", type: "function" },
    { label: "Console.Write", detail: "System · imprimir sin salto", type: "function" },
    { label: "Console.ReadLine", detail: "System · leer línea de stdin", type: "function" },
    { label: "namespace", detail: "C# · espacio de nombres", type: "keyword" },
    { label: "using", detail: "C# · directiva o bloque de recurso", type: "keyword" },
    { label: "public", detail: "C# · acceso público", type: "keyword" },
    { label: "private", detail: "C# · acceso privado", type: "keyword" },
    { label: "protected", detail: "C# · acceso protegido", type: "keyword" },
    { label: "static", detail: "C# · miembro estático", type: "keyword" },
    { label: "readonly", detail: "C# · campo solo lectura", type: "keyword" },
    { label: "class", detail: "C# · declarar clase", type: "keyword" },
    { label: "record", detail: "C# · tipo de dato inmutable", type: "keyword" },
    { label: "struct", detail: "C# · tipo por valor", type: "keyword" },
    { label: "interface", detail: "C# · declarar interfaz", type: "keyword" },
    { label: "async", detail: "C# · método asíncrono", type: "keyword" },
    { label: "await", detail: "C# · esperar Task", type: "keyword" },
    { label: "override", detail: "C# · sobrescribir método virtual", type: "keyword" },
    { label: "var", detail: "C# · inferencia de tipo local", type: "keyword" },
    { label: "return", detail: "C# · retornar valor", type: "keyword" },
    { label: "Task", detail: "Threading.Tasks · operación asíncrona", type: "type" },
    { label: "List", detail: "Collections.Generic · lista tipada", type: "type" },
    { label: "Dictionary", detail: "Collections.Generic · diccionario", type: "type" },
    { label: "IEnumerable", detail: "Collections.Generic · secuencia iterable", type: "type" },
    { label: "string.Join", detail: "System · unir colección en cadena", type: "function" },
    { label: "Select", detail: "LINQ · proyectar elementos", type: "function" },
    { label: "Where", detail: "LINQ · filtrar elementos", type: "function" }
  ],
  markdown: [
    { label: "# ", detail: "Markdown · encabezado nivel 1", type: "keyword" },
    { label: "## ", detail: "Markdown · encabezado nivel 2", type: "keyword" },
    { label: "### ", detail: "Markdown · encabezado nivel 3", type: "keyword" },
    { label: "- [ ] ", detail: "Markdown · tarea pendiente", type: "keyword" },
    { label: "- [x] ", detail: "Markdown · tarea completada", type: "keyword" },
    { label: "```js", detail: "Markdown · bloque de código JavaScript", type: "keyword" },
    { label: "```python", detail: "Markdown · bloque de código Python", type: "keyword" },
    { label: "```sql", detail: "Markdown · bloque de código SQL", type: "keyword" },
    { label: "**negrita**", detail: "Markdown · texto en negrita", type: "keyword" },
    { label: "*cursiva*", detail: "Markdown · texto en cursiva", type: "keyword" },
    { label: "~~tachado~~", detail: "Markdown · texto tachado", type: "keyword" },
    { label: "> ", detail: "Markdown · cita (blockquote)", type: "keyword" },
    { label: "---", detail: "Markdown · separador horizontal", type: "keyword" },
    { label: "[texto](https://)", detail: "Markdown · enlace externo", type: "keyword" },
    { label: "![alt](ruta.png)", detail: "Markdown · imagen", type: "keyword" }
  ],
  json: [
    { label: "true", detail: "JSON · booleano verdadero", type: "constant" },
    { label: "false", detail: "JSON · booleano falso", type: "constant" },
    { label: "null", detail: "JSON · valor nulo", type: "constant" },
    { label: "\"name\"", detail: "JSON · nombre de paquete o recurso", type: "property" },
    { label: "\"version\"", detail: "JSON · versión semántica", type: "property" },
    { label: "\"description\"", detail: "JSON · descripción", type: "property" },
    { label: "\"scripts\"", detail: "JSON · comandos ejecutables", type: "property" },
    { label: "\"dependencies\"", detail: "JSON · dependencias de producción", type: "property" },
    { label: "\"type\"", detail: "JSON · tipo de elemento o módulo", type: "property" },
    { label: "\"id\"", detail: "JSON · identificador único", type: "property" },
    { label: "\"enabled\"", detail: "JSON · bandera de activación", type: "property" },
    { label: "\"items\"", detail: "JSON · lista de elementos", type: "property" }
  ]
};

/**
 * Extrae el fragmento de palabra o directiva inmediatamente anterior a la posición del cursor.
 * @param {string} docText
 * @param {number} cursorOffset
 * @returns {{ word: string, from: number, to: number }}
 */
export function extractWordBeforeCursor(docText, cursorOffset) {
  const safeDoc = String(docText ?? "");
  const pos = Math.min(Math.max(0, Number(cursorOffset) || 0), safeDoc.length);
  // Si el carácter inmediatamente posterior al cursor es alfanumérico, no estamos al final de la palabra
  if (pos < safeDoc.length && /[A-Za-z0-9_]/.test(safeDoc[pos])) {
    return { word: "", from: pos, to: pos };
  }
  const beforeStart = Math.max(0, pos - 128);
  const before = safeDoc.slice(beforeStart, pos);
  const match = before.match(/(^|[^A-Za-z0-9_])(#?[A-Za-z_][A-Za-z0-9_:.!-]*)$/);
  if (!match) {
    return { word: "", from: pos, to: pos };
  }
  const word = match[2];
  return {
    word,
    from: pos - word.length,
    to: pos
  };
}

/**
 * Distancia de edición Damerau-Levenshtein acotada con buffer plano Uint16Array y salida temprana.
 * @param {string} a
 * @param {string} b
 * @param {number} [maxAllowed=Infinity]
 * @returns {number}
 */
function computeEditDistance(a, b, maxAllowed = Infinity) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (Math.abs(m - n) > maxAllowed) return maxAllowed + 1;

  const stride = n + 1;
  const dp = new Uint16Array((m + 1) * stride);
  for (let i = 0; i <= m; i++) dp[i * stride] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    const row = i * stride;
    const prevRow = row - stride;
    const prevPrevRow = prevRow - stride;
    const ca = a.charCodeAt(i - 1);
    let rowMin = 65535;
    for (let j = 1; j <= n; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = dp[prevRow + j] + 1;
      const ins = dp[row + j - 1] + 1;
      if (ins < val) val = ins;
      const sub = dp[prevRow + j - 1] + cost;
      if (sub < val) val = sub;
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        const trans = dp[prevPrevRow + j - 2] + 1;
        if (trans < val) val = trans;
      }
      dp[row + j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxAllowed) return maxAllowed + 1;
  }
  return dp[m * stride + n];
}

const COMPOUND_DELIM_RE = /[#:.<>\s]/;
const SEGMENT_SPLIT_RE = /(?:::|\.|\s+|<|>)/;

function scoreCompletionNormalized(q, candidateLabel) {
  const c = String(candidateLabel || "").trim().toLowerCase();
  if (!q || !c || q === c) return 0;

  // 1. Coincidencia exacta de prefijo (ej: "prin" -> "printf")
  if (c.startsWith(q)) {
    return 100 - Math.min(25, c.length - q.length);
  }

  // 2. Coincidencia sin el "#" inicial o tras "::", ".", " " o "<" (solo si contiene delimitadores)
  let targetWord = c;
  if (COMPOUND_DELIM_RE.test(c)) {
    const stripped = c.charCodeAt(0) === 35 ? c.slice(1) : c;
    if (stripped !== c && stripped.startsWith(q)) {
      return 92 - Math.min(25, stripped.length - q.length);
    }
    const segments = c.split(SEGMENT_SPLIT_RE).filter(Boolean);
    for (const seg of segments) {
      if (seg !== q && seg.startsWith(q)) {
        return 86 - Math.min(20, seg.length - q.length);
      }
    }
    if (segments.length > 0) {
      targetWord = segments[segments.length - 1];
    } else {
      targetWord = stripped;
    }
  }

  // 3. Coincidencia de subcadena directa con 2+ letras (ej: "prin" dentro de "fprintf" o "sprintf")
  if (q.length >= 2) {
    const idx = c.indexOf(q);
    if (idx !== -1) {
      return 74 - Math.min(18, idx * 2) - Math.min(15, c.length - q.length);
    }
  }

  // 4. A partir de 3 letras: subsecuencia en orden o similitud por distancia de edición (typos)
  if (q.length >= 3) {
    if (targetWord.charCodeAt(0) === q.charCodeAt(0)) {
      // 4a. Subsecuencia ordenada con la misma inicial (ej: "prtf" -> "printf", "scnf" -> "scanf")
      let qi = 0;
      for (let ci = 0; ci < targetWord.length && qi < q.length; ci++) {
        if (targetWord.charCodeAt(ci) === q.charCodeAt(qi)) qi++;
      }
      if (qi === q.length) {
        return 62 - Math.min(20, targetWord.length - q.length);
      }

      // 4b. Similitud con el prefijo o palabra completa (ej: "prinf" -> "printf", "retrun" -> "return")
      const maxAllowed = q.length >= 5 ? 2 : 1;
      const prefixSlice = targetWord.slice(0, Math.min(targetWord.length, q.length + 1));
      const distPrefix = Math.abs(q.length - prefixSlice.length) <= maxAllowed
        ? computeEditDistance(q, prefixSlice, maxAllowed)
        : maxAllowed + 1;
      const distFull =
        targetWord.length <= 40 && Math.abs(q.length - targetWord.length) <= maxAllowed
          ? computeEditDistance(q, targetWord, maxAllowed)
          : maxAllowed + 1;
      const bestDist = Math.min(distPrefix, distFull);
      if (bestDist <= maxAllowed) {
        return 54 - bestDist * 10 - Math.min(12, Math.abs(targetWord.length - q.length));
      }
    }
  }

  return 0;
}

/**
 * Calcula un puntaje de coincidencia (0 a 100) entre lo que el usuario está escribiendo (query)
 * y una palabra candidata del lenguaje o del archivo.
 * Soporta prefijos exactos (`prin` -> `printf`), miembros (`cout` -> `std::cout`),
 * subcadenas (`prin` -> `fprintf`) y similitud difusa de 3+ letras (`prinf` -> `printf`).
 *
 * @param {string} query
 * @param {string} candidateLabel
 * @returns {number}
 */
export function scoreCompletionMatch(query, candidateLabel) {
  const q = String(query || "").trim().toLowerCase();
  return scoreCompletionNormalized(q, candidateLabel);
}

const IDENTIFIER_SCAN_REGEX = /[A-Za-z_][A-Za-z0-9_]{2,50}/g;
const MAX_IDENT_SCAN_CHARS = 120000;
const MAX_DOC_IDENTIFIERS = 6000;
const IDENT_CACHE_MAX_ENTRIES = 12;
const docIdentifierCache = new Map();

/**
 * Extrae y memoiza en un caché LRU acotado el vocabulario de identificadores del documento
 * para evitar re-escanear y re-tokenizar todo el texto en cada pulsación de tecla.
 * @param {string} docText
 * @returns {string[]}
 */
export function extractDocumentIdentifiers(docText) {
  if (!docText || typeof docText !== "string") return [];
  const sample = docText.length > MAX_IDENT_SCAN_CHARS ? docText.slice(0, MAX_IDENT_SCAN_CHARS) : docText;
  const cacheKey = `${sample.length}:${sample.slice(0, 64)}:${sample.slice(-64)}`;
  const cached = docIdentifierCache.get(cacheKey);
  if (cached && cached.source === sample) {
    docIdentifierCache.delete(cacheKey);
    docIdentifierCache.set(cacheKey, cached);
    return cached.words;
  }

  const seenWords = new Set();
  IDENTIFIER_SCAN_REGEX.lastIndex = 0;
  let match;
  while ((match = IDENTIFIER_SCAN_REGEX.exec(sample)) !== null) {
    seenWords.add(match[0]);
    if (seenWords.size >= MAX_DOC_IDENTIFIERS) break;
  }
  const words = Array.from(seenWords);
  if (docIdentifierCache.size >= IDENT_CACHE_MAX_ENTRIES) {
    const oldestKey = docIdentifierCache.keys().next().value;
    if (oldestKey !== undefined) {
      docIdentifierCache.delete(oldestKey);
    }
  }
  docIdentifierCache.set(cacheKey, { source: sample, words });
  return words;
}

/**
 * Vacía el caché LRU de identificadores del documento (útil al cambiar o eliminar proyectos en iPadOS).
 */
export function clearDocumentIdentifierCache() {
  docIdentifierCache.clear();
}

/**
 * Extensiones reconocidas para autocompletado de rutas de imágenes y assets del proyecto.
 */
export const ASSET_IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"
]);

const ASSET_MEDIA_EXTENSIONS = new Set([
  ...ASSET_IMAGE_EXTENSIONS,
  "mp4", "webm", "ogg", "mp3", "wav", "woff", "woff2", "ttf", "otf"
]);

const ASSET_SCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx"]);

function compareScoredCompletions(a, b) {
  return b.score - a.score || a.label.length - b.label.length || a.label.localeCompare(b.label);
}

/**
 * Calcula una ruta relativa limpia desde `fromFilePath` hasta `targetFilePath` (incluyendo `../` si hace falta).
 * @param {string} fromFilePath
 * @param {string} targetFilePath
 * @returns {string}
 */
export function computeRelativeAssetPath(fromFilePath, targetFilePath) {
  const target = normalizeSlashPath(targetFilePath);
  if (!target) return "";
  const fromNorm = normalizeSlashPath(fromFilePath);
  const fromParts = fromNorm ? fromNorm.split("/") : [];
  if (fromParts.length > 0) fromParts.pop(); // quitar nombre de archivo activo
  const targetParts = target.split("/");

  let common = 0;
  while (common < fromParts.length && common < targetParts.length - 1 && fromParts[common] === targetParts[common]) {
    common += 1;
  }

  const upCount = fromParts.length - common;
  const ups = upCount > 0 ? Array(upCount).fill("..") : [];
  const rest = targetParts.slice(common);
  return [...ups, ...rest].join("/");
}

/**
 * Detecta si el cursor está dentro de una referencia de ruta de imagen o asset en HTML, CSS o Markdown
 * (`<img src="...">`, `<source srcset="...">`, `<link href="...">`, `<script src="...">`, `url(...)`, `![](...)`).
 *
 * @param {string} docText
 * @param {number} cursorOffset
 * @param {string} [lang=""]
 * @returns {{ kind: "image" | "media" | "css" | "script" | "asset", query: string, from: number, to: number, quote: string } | null}
 */
export function extractAssetPathContext(docText, cursorOffset, lang = "") {
  const safeDoc = String(docText ?? "");
  const pos = Math.min(Math.max(0, Number(cursorOffset) || 0), safeDoc.length);
  const winStart = Math.max(0, pos - 240);
  const before = safeDoc.slice(winStart, pos);
  const lowerLang = String(lang || "").toLowerCase();

  const isExternal = (q) => /^(?:https?:|data:|blob:|mailto:|tel:|javascript:|\/\/|#)/i.test(q.trim());

  // 1. CSS url(...) — válido en .css y dentro de <style> / style="" en HTML
  if (!lowerLang || lowerLang === "css" || lowerLang === "html" || lowerLang === "htm") {
    const cssUrlMatch = before.match(/url\(\s*(["']?)([^"'()\r\n]*)$/i);
    if (cssUrlMatch) {
      const quote = cssUrlMatch[1] || "";
      const query = cssUrlMatch[2] || "";
      if (!isExternal(query)) {
        return {
          kind: "image",
          query,
          from: pos - query.length,
          to: pos,
          quote
        };
      }
      return null;
    }
  }

  // 2. Markdown ![alt](ruta...)
  if (lowerLang === "markdown" || lowerLang === "md") {
    const mdImgMatch = before.match(/!\[[^\]\r\n]*\]\(([^)\r\n\s]*)$/);
    if (mdImgMatch) {
      const query = mdImgMatch[1] || "";
      if (!isExternal(query)) {
        return {
          kind: "image",
          query,
          from: pos - query.length,
          to: pos,
          quote: ""
        };
      }
      return null;
    }
  }

  // 3. Etiquetas HTML abiertas: <img src=", <source srcset=", <link href=", <script src=", <video poster=", <image href="
  if (!lowerLang || lowerLang === "html" || lowerLang === "htm") {
    const lastLt = before.lastIndexOf("<");
    const lastGt = before.lastIndexOf(">");
    if (lastLt !== -1 && lastLt > lastGt) {
      const tagFragment = before.slice(lastLt);
      const tagNameMatch = tagFragment.match(/^<([a-zA-Z][a-zA-Z0-9:-]*)\b/);
      if (!tagNameMatch) return null;
      const tagName = tagNameMatch[1].toLowerCase();

      const attrMatch = tagFragment.match(/\b(srcset|src|href|xlink:href|poster)\s*=\s*(["'])([^"'\r\n]*)$/i);
      if (!attrMatch) return null;

      const attrName = attrMatch[1].toLowerCase();
      const quote = attrMatch[2];
      let query = attrMatch[3] || "";

      if (attrName === "srcset") {
        // En srcset="a.png 1x, b..." completar el segmento tras la última coma
        const lastComma = query.lastIndexOf(",");
        if (lastComma !== -1) {
          query = query.slice(lastComma + 1);
        }
        const leadingWs = query.match(/^\s*/)?.[0]?.length || 0;
        query = query.slice(leadingWs);
        // Si ya hay espacio (descriptor 1x / 2x), no estamos editando la URL
        if (/\s/.test(query)) return null;
      }

      if (isExternal(query)) return null;

      let kind = null;
      if (tagName === "img" && (attrName === "src" || attrName === "srcset")) {
        kind = "image";
      } else if (tagName === "source" && (attrName === "srcset" || attrName === "src")) {
        kind = "image";
      } else if (tagName === "input" && attrName === "src") {
        kind = "image";
      } else if (tagName === "image" && (attrName === "href" || attrName === "xlink:href")) {
        kind = "image";
      } else if (tagName === "video" && attrName === "poster") {
        kind = "image";
      } else if ((tagName === "video" || tagName === "audio") && attrName === "src") {
        kind = "media";
      } else if (tagName === "script" && attrName === "src") {
        kind = "script";
      } else if (tagName === "link" && attrName === "href") {
        if (/\brel\s*=\s*["'][^"']*stylesheet/i.test(tagFragment)) {
          kind = "css";
        } else if (/\brel\s*=\s*["'][^"']*icon/i.test(tagFragment)) {
          kind = "image";
        } else {
          kind = "asset";
        }
      }

      if (kind) {
        return {
          kind,
          query,
          from: pos - query.length,
          to: pos,
          quote
        };
      }
    }
  }

  return null;
}

/**
 * Sugiere rutas relativas de imágenes y assets del proyecto para el contexto de cursor detectado.
 *
 * @param {Iterable<string>} projectPaths
 * @param {string} activeFilePath
 * @param {{ kind: string, query: string }} pathContext
 * @param {number} [limit=12]
 * @returns {Array<{ label: string, apply: string, detail: string, type: string, score: number }>}
 */
export function getAssetPathCompletions(projectPaths, activeFilePath, pathContext, limit = 12) {
  if (!projectPaths || !pathContext) return [];
  const kind = pathContext.kind || "image";
  const rawQuery = String(pathContext.query || "").trim();
  const useDotSlash = rawQuery.startsWith("./");
  const useRootSlash = rawQuery.startsWith("/");
  const cleanQuery = rawQuery.replace(/^\.\//, "").replace(/^\/+/, "").toLowerCase();
  const normalizedActive = normalizeSlashPath(activeFilePath);

  const matchesKind = (ext) => {
    if (!ext) return false;
    if (kind === "image") return ASSET_IMAGE_EXTENSIONS.has(ext);
    if (kind === "media") return ASSET_MEDIA_EXTENSIONS.has(ext);
    if (kind === "css") return ext === "css";
    if (kind === "script") return ASSET_SCRIPT_EXTENSIONS.has(ext);
    return ext === "css" || ASSET_IMAGE_EXTENSIONS.has(ext) || ext === "json";
  };

  const detailForExt = (ext) => {
    if (ASSET_IMAGE_EXTENSIONS.has(ext)) return `imagen .${ext} · proyecto`;
    if (ext === "css") return "hoja CSS · proyecto";
    if (ASSET_SCRIPT_EXTENSIONS.has(ext)) return `script .${ext} · proyecto`;
    return `asset .${ext} · proyecto`;
  };

  const seen = new Set();
  const scored = [];

  for (const rawPath of projectPaths) {
    const norm = normalizeSlashPath(rawPath);
    if (!norm || norm === normalizedActive || seen.has(norm)) continue;
    const ext = getPathExtension(norm);
    if (!matchesKind(ext)) continue;
    seen.add(norm);

    const rel = computeRelativeAssetPath(normalizedActive, norm);
    let candidate = rel;
    if (useRootSlash) {
      candidate = `/${norm}`;
    } else if (useDotSlash && !rel.startsWith("../")) {
      candidate = `./${rel}`;
    }

    const candCompare = candidate.replace(/^\.\//, "").replace(/^\/+/, "").toLowerCase();
    const baseName = norm.split("/").pop().toLowerCase();

    let score = 0;
    if (!cleanQuery) {
      score = rel.startsWith("../") ? 72 : 85;
    } else if (candCompare === cleanQuery) {
      continue;
    } else if (candCompare.startsWith(cleanQuery)) {
      score = 100 - Math.min(20, candCompare.length - cleanQuery.length);
    } else if (baseName.startsWith(cleanQuery)) {
      score = 92 - Math.min(20, baseName.length - cleanQuery.length);
    } else if (candCompare.includes(cleanQuery)) {
      score = 78 - Math.min(18, candCompare.indexOf(cleanQuery));
    } else if (norm.toLowerCase().includes(cleanQuery)) {
      score = 72;
    } else {
      continue;
    }

    scored.push({
      label: candidate,
      apply: candidate,
      detail: detailForExt(ext),
      type: "constant",
      score
    });
  }

  scored.sort(compareScoredCompletions);
  return scored.slice(0, Math.max(1, limit));
}

/**
 * Obtiene sugerencias de autocompletado unificadas: primero rutas de imágenes/assets del proyecto
 * cuando el cursor está dentro de `src=""`, `srcset=""`, `href=""` o `url(...)`, y luego vocabulario
 * del lenguaje e identificadores del documento.
 *
 * @param {{
 *   lang: string,
 *   docText: string,
 *   cursorOffset: number,
 *   docWords?: string | Iterable<string>,
 *   projectPaths?: Iterable<string> | null,
 *   activeFilePath?: string,
 *   limit?: number,
 *   explicit?: boolean
 * }} params
 */
export function getEditorCompletions({
  lang,
  docText,
  cursorOffset,
  docWords = null,
  projectPaths = null,
  activeFilePath = "",
  limit = 8,
  explicit = false
}) {
  const assetCtx = extractAssetPathContext(docText, cursorOffset, lang);
  if (assetCtx && projectPaths) {
    const items = getAssetPathCompletions(projectPaths, activeFilePath, assetCtx, limit);
    if (items.length > 0) {
      return {
        from: assetCtx.from,
        to: assetCtx.to,
        word: assetCtx.query,
        isAssetPath: true,
        items
      };
    }
  }

  const wordRange = extractWordBeforeCursor(docText, cursorOffset);
  if (!wordRange.word || (wordRange.word.length < 2 && !explicit)) {
    return {
      from: wordRange.from,
      to: wordRange.to,
      word: wordRange.word,
      isAssetPath: false,
      items: []
    };
  }
  const items = getLanguageCompletions(lang, wordRange.word, docWords ?? docText, limit);
  return {
    from: wordRange.from,
    to: wordRange.to,
    word: wordRange.word,
    isAssetPath: false,
    items
  };
}

/**
 * Obtiene la lista ordenada de sugerencias de autocompletado para el lenguaje activo y el documento actual.
 * En C++ incluye tanto el vocabulario de C++ como las funciones estándar de C (`printf`, `scanf`, etc.).
 * Si se pasa `options.projectPaths` junto a `options.assetContext`, prioriza rutas de assets del proyecto.
 *
 * @param {string} lang
 * @param {string} query
 * @param {string | Iterable<string>} [docTextOrWords=""]
 * @param {number} [limit=8]
 * @param {{ projectPaths?: Iterable<string> | null, activeFilePath?: string, assetContext?: { kind: string, query: string } | null } | null} [options=null]
 * @returns {Array<{ label: string, apply: string, detail: string, type: string, score: number }>}
 */
export function getLanguageCompletions(lang, query, docTextOrWords = "", limit = 8, options = null) {
  if (options?.projectPaths && options?.assetContext) {
    const assetItems = getAssetPathCompletions(
      options.projectPaths,
      options.activeFilePath || "",
      options.assetContext,
      limit
    );
    if (assetItems.length > 0) {
      return assetItems;
    }
  }
  const cleanQuery = String(query || "").trim();
  if (cleanQuery.length < 2) return [];
  const normalizedQuery = cleanQuery.toLowerCase();

  const canonicalLang = lang ? normalizeLanguageId(lang) : "js";
  const normalizedLang = canonicalLang === "tsx" ? "ts" : canonicalLang;

  const pool = [];
  if (Object.hasOwn(LANGUAGE_COMPLETIONS, normalizedLang)) {
    pool.push(...LANGUAGE_COMPLETIONS[normalizedLang]);
  }
  if (normalizedLang === "cpp" && Object.hasOwn(LANGUAGE_COMPLETIONS, "c")) {
    pool.push(...LANGUAGE_COMPLETIONS.c);
  }
  if (normalizedLang === "ts" && Object.hasOwn(LANGUAGE_COMPLETIONS, "js")) {
    pool.push(...LANGUAGE_COMPLETIONS.js);
  }

  const seen = new Set();
  const scored = [];

  for (const item of pool) {
    if (seen.has(item.label)) continue;
    const score = scoreCompletionNormalized(normalizedQuery, item.label);
    if (score > 0) {
      seen.add(item.label);
      scored.push({
        label: item.label,
        apply: item.label,
        detail: item.detail || "",
        type: item.type || "keyword",
        score: score + 5 // Prioridad leve para palabras estándar del lenguaje
      });
    }
  }

  // Extraer o reutilizar vocabulario de identificadores definidos por el usuario en el archivo actual
  const docWords = typeof docTextOrWords === "string"
    ? extractDocumentIdentifiers(docTextOrWords)
    : (docTextOrWords && typeof docTextOrWords[Symbol.iterator] === "function" ? docTextOrWords : null);

  if (docWords) {
    for (const word of docWords) {
      if (seen.has(word) || word === cleanQuery) continue;
      const score = scoreCompletionNormalized(normalizedQuery, word);
      if (score > 0) {
        seen.add(word);
        scored.push({
          label: word,
          apply: word,
          detail: "en este archivo",
          type: "variable",
          score
        });
      }
    }
  }

  scored.sort(compareScoredCompletions);
  return scored.slice(0, Math.max(1, limit));
}

/**
 * Controlador visual de la barra inferior de sugerencias en vivo (`#editor-autocomplete-bar`),
 * que muestra opciones para elegir con un toque o con Tab mientras el usuario escribe.
 */
export function createAutocompleteBarController({
  mountEl,
  onAccept,
  enabled = true,
  sharedGlobalBar = true
}) {
  if (!enabled) {
    return {
      update() {},
      hide() {},
      acceptCurrent() {
        return false;
      },
      isOpen: () => false,
      destroy() {}
    };
  }

  let barEl =
    sharedGlobalBar && typeof document !== "undefined"
      ? document.getElementById("editor-autocomplete-bar")
      : null;
  let trackEl =
    sharedGlobalBar && typeof document !== "undefined"
      ? document.getElementById("editor-autocomplete-track")
      : null;
  let createdLocally = false;

  if (!barEl && mountEl && typeof document !== "undefined") {
    barEl = document.createElement("div");
    barEl.className = "editor-autocomplete-bar";
    barEl.setAttribute("role", "region");
    barEl.setAttribute("aria-label", "Sugerencias de autocompletado");
    barEl.hidden = true;

    const hintEl = document.createElement("span");
    hintEl.className = "editor-autocomplete-hint";
    hintEl.textContent = "Sugerencias";

    trackEl = document.createElement("div");
    trackEl.className = "editor-autocomplete-track";

    barEl.append(hintEl, trackEl);
    const parent = mountEl.parentElement || mountEl;
    parent.appendChild(barEl);
    createdLocally = true;
  }

  let currentItems = [];
  let selectedIndex = 0;
  let currentWordRange = { word: "", from: 0, to: 0 };
  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerController ? { signal: listenerController.signal } : undefined;

  if (trackEl && typeof trackEl.addEventListener === "function") {
    trackEl.addEventListener("pointerdown", (e) => {
      if (e.target?.closest?.(".editor-autocomplete-pill")) {
        e.preventDefault();
      }
    }, listenOpts);

    trackEl.addEventListener("click", (e) => {
      const btn = e.target?.closest?.(".editor-autocomplete-pill");
      if (!btn) return;
      e.preventDefault();
      const idx = parseInt(btn.dataset?.acIndex, 10);
      const item = Number.isInteger(idx) ? currentItems[idx] : null;
      if (item) {
        onAccept(item, currentWordRange);
      }
    }, listenOpts);
  }

  function update(items, wordRange) {
    currentItems = Array.isArray(items) ? items : [];
    currentWordRange = wordRange || { word: "", from: 0, to: 0 };
    selectedIndex = 0;

    if (!barEl || !trackEl) return;

    if (currentItems.length === 0) {
      barEl.hidden = true;
      trackEl.innerHTML = "";
      return;
    }

    barEl.hidden = false;
    renderPills();
  }

  function renderPills() {
    if (!trackEl) return;
    trackEl.innerHTML = "";
    const frag = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;
    currentItems.slice(0, 6).forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = idx === selectedIndex
        ? "editor-autocomplete-pill is-selected"
        : "editor-autocomplete-pill";
      btn.dataset.acIndex = String(idx);
      btn.setAttribute("aria-label", `Autocompletar ${item.label}`);
      btn.title = item.detail ? `${item.label} (${item.detail})` : item.label;

      const labelSpan = document.createElement("span");
      labelSpan.className = "editor-autocomplete-label code-font";
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);

      if (item.detail) {
        const detailSpan = document.createElement("span");
        detailSpan.className = "editor-autocomplete-detail";
        detailSpan.textContent = item.detail.split("·")[0].trim();
        btn.appendChild(detailSpan);
      }

      if (idx === selectedIndex) {
        const kbd = document.createElement("kbd");
        kbd.className = "editor-autocomplete-kbd";
        kbd.textContent = "Tab";
        btn.appendChild(kbd);
      }

      if (frag) {
        frag.appendChild(btn);
      } else {
        trackEl.appendChild(btn);
      }
    });
    if (frag) {
      trackEl.appendChild(frag);
    }
  }

  function hide() {
    currentItems = [];
    selectedIndex = 0;
    if (barEl) barEl.hidden = true;
    if (trackEl) trackEl.innerHTML = "";
  }

  function acceptCurrent() {
    if (currentItems.length === 0) return false;
    const chosen = currentItems[selectedIndex] || currentItems[0];
    if (!chosen) return false;
    onAccept(chosen, currentWordRange);
    return true;
  }

  return {
    update,
    hide,
    acceptCurrent,
    isOpen: () => currentItems.length > 0,
    destroy() {
      listenerController?.abort();
      hide();
      if (createdLocally && barEl?.parentElement) {
        barEl.remove();
      }
    }
  };
}
