<?php
declare(strict_types=1);

namespace PayPersonal\Webhook;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

final class LaravelController
{
    public function __invoke(Request $request): JsonResponse
    {
        [$status, $response] = Inbox::receive(
            $request->getContent(),
            (string) $request->header('X-SePay-Timestamp'),
            (string) $request->header('X-SePay-Signature'),
            (string) $request->header('X-Delivery-Id'),
            (string) config('pay-personal.source'),
            (string) config('pay-personal.secret'),
            (string) config('pay-personal.bank'),
            (string) config('pay-personal.account'),
            static fn () => DB::connection()->getPdo(),
        );

        return new JsonResponse($response, $status);
    }
}
