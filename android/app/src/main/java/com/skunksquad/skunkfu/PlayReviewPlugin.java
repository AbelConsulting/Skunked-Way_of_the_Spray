package com.skunksquad.skunkfu;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;

@CapacitorPlugin(name = "PlayReview")
public class PlayReviewPlugin extends Plugin {
    @PluginMethod
    public void requestReview(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity available for the review flow");
            return;
        }
        activity.runOnUiThread(() -> {
            ReviewManager manager = ReviewManagerFactory.create(activity);
            manager.requestReviewFlow().addOnCompleteListener(request -> {
                if (!request.isSuccessful()) {
                    call.reject("Unable to request the Play review flow", request.getException());
                    return;
                }
                WebView webView = getBridge().getWebView();
                if (webView == null) {
                    call.reject("No WebView available for the review flow");
                    return;
                }
                webView.evaluateJavascript(
                    "!!(window.PlayReview && window.PlayReview.canLaunch())",
                    ready -> {
                        if (!"true".equals(ready) || activity.isFinishing()
                                || activity.isDestroyed() || !activity.hasWindowFocus()) {
                            JSObject result = new JSObject();
                            result.put("launched", false);
                            call.resolve(result);
                            return;
                        }
                        manager.launchReviewFlow(activity, request.getResult()).addOnCompleteListener(flow -> {
                            if (flow.isSuccessful()) {
                                JSObject result = new JSObject();
                                result.put("launched", true);
                                call.resolve(result);
                            } else {
                                call.reject("Unable to launch the Play review flow", flow.getException());
                            }
                        });
                    });
            });
        });
    }

    @PluginMethod
    public void openStore(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity available to open Google Play");
            return;
        }
        activity.runOnUiThread(() -> {
            String packageName = activity.getPackageName();
            Intent playStore = new Intent(Intent.ACTION_VIEW,
                    Uri.parse("market://details?id=" + packageName));
            playStore.setPackage("com.android.vending");
            try {
                activity.startActivity(playStore);
                call.resolve();
            } catch (ActivityNotFoundException noStore) {
                try {
                    activity.startActivity(new Intent(Intent.ACTION_VIEW,
                            Uri.parse("https://play.google.com/store/apps/details?id=" + packageName)));
                    call.resolve();
                } catch (ActivityNotFoundException noBrowser) {
                    call.reject("Unable to open the Google Play listing", noBrowser);
                }
            }
        });
    }
}
