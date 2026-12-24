package com.orbising.orbis

import android.content.Context
import okhttp3.OkHttpClient
import java.net.URI

/**
 * WorkBuddy 站点反代鉴权适配。
 *
 * WorkBuddy 站点支持三种鉴权入口：`?sharecode=`、请求头 `X-Share-Code`、
 * cookie `__wb_rsc`。原生 Orbis App 的配对二维码只携带 `relayUrl`，OkHttp
 * 也不带浏览器 cookie，因此统一在这里给发往 WorkBuddy 站点的 HTTP 与
 * WebSocket 握手请求追加 `X-Share-Code` 头。
 *
 * 分享码只影响 `*.app.workbuddy.host`，不会泄漏到用户自建的其他 Relay。
 */
object WorkBuddyRelayAuth {
    private const val PREFS_NAME = "orbis_wb_relay"
    private const val KEY_SHARE_CODE = "share_code"
    private const val HEADER_NAME = "X-Share-Code"
    private const val HOST_SUFFIX = ".app.workbuddy.host"

    @Volatile
    var shareCode: String = ""

    /** 当前动态强密码（配对时校验、每次配对成功后轮换），只驻留内存不落盘。 */
    @Volatile
    var pairingPassword: String = ""

    fun init(context: Context) {
        shareCode = context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_SHARE_CODE, "")
            .orEmpty()
    }

    fun setShareCode(context: Context, value: String) {
        val code = value.trim()
        shareCode = code
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SHARE_CODE, code)
            .apply()
    }

    /** 从 relayUrl 查询参数中提取 sharecode，并返回剥掉查询串的规范 relayUrl。 */
    fun normalizeRelayUrl(relayUrl: String): Pair<String, String?> {
        val raw = relayUrl.trim()
        val uri = runCatching { URI(raw) }.getOrNull() ?: return raw to null
        val query = uri.query.orEmpty()
        val code = query.split("&")
            .firstNotNullOfOrNull { part ->
                val kv = part.split("=", limit = 2)
                if (kv.size == 2 && kv[0].equals("sharecode", ignoreCase = true)) {
                    kv[1].takeIf(String::isNotBlank)
                } else null
            }
        if (code == null) return raw to null
        val port = if (uri.port == -1) "" else ":${uri.port}"
        val scheme = uri.scheme ?: return raw to null
        val host = uri.host ?: return raw to null
        return "$scheme://$host$port" to code
    }

    fun isWorkBuddyRelay(url: String): Boolean = runCatching {
        URI(url).host?.endsWith(HOST_SUFFIX, ignoreCase = true) == true
    }.getOrDefault(false)

    /** 给任意 OkHttp 请求补 WorkBuddy 分享码头（测试与自定义客户端可显式调用）。 */
    fun apply(request: okhttp3.Request): okhttp3.Request {
        val code = shareCode
        if (code.isEmpty() || request.header(HEADER_NAME) != null
            || !isWorkBuddyRelay(request.url.toString())
        ) return request
        return request.newBuilder().header(HEADER_NAME, code).build()
    }
}

/** OkHttp 的 WebSocket 握手同样走 application interceptor，一处覆盖 HTTP + WS。 */
internal fun OkHttpClient.Builder.withWorkBuddyAuth(): OkHttpClient.Builder = addInterceptor { chain ->
    chain.proceed(WorkBuddyRelayAuth.apply(chain.request()))
}
