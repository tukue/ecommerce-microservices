package com.grocery.microservices.order.service;

import com.grocery.microservices.order.model.Order;
import com.grocery.microservices.order.model.OrderStatus;
import com.grocery.microservices.order.repository.OrderRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

@Service
public class OrderPersistenceService {
    private static final Logger log = LoggerFactory.getLogger(OrderPersistenceService.class);
    private final OrderRepository repository;

    private final TransactionTemplate checkoutTransaction;

    public OrderPersistenceService(OrderRepository repository, PlatformTransactionManager transactions) {
        this.repository = repository;
        this.checkoutTransaction = new TransactionTemplate(transactions);
    }

    /** Observe completion so checkout never treats an unknown commit outcome as a rollback. */
    public Order createCheckoutOrder(Order order, String correlationId) {
        int[] completion = {TransactionSynchronization.STATUS_UNKNOWN};
        try {
            return checkoutTransaction.execute(status -> {
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override
                    public void afterCompletion(int outcome) {
                        completion[0] = outcome;
                    }
                });
                return createOrder(order, correlationId);
            });
        } catch (RuntimeException cause) {
            throw new CheckoutWriteException(cause,
                    completion[0] == TransactionSynchronization.STATUS_ROLLED_BACK);
        }
    }

    static final class CheckoutWriteException extends RuntimeException {
        private final boolean rollbackConfirmed;

        CheckoutWriteException(RuntimeException cause, boolean rollbackConfirmed) {
            super(cause);
            this.rollbackConfirmed = rollbackConfirmed;
        }

        boolean rollbackConfirmed() { return rollbackConfirmed; }
        RuntimeException failure() { return (RuntimeException) getCause(); }
    }

    @Transactional
    public Order createOrder(Order order, String correlationId) {
        if (order.getIdempotencyKey() == null || order.getIdempotencyKey().isBlank()) {
            order.setIdempotencyKey(UUID.randomUUID().toString());
        }
        order.setStatus(OrderStatus.PENDING);
        order.setOrderDate(LocalDateTime.now());
        order.setCorrelationId(correlationId == null || correlationId.isBlank()
                ? UUID.randomUUID().toString()
                : correlationId);
        Order savedOrder = repository.save(order);
        log.info("EVENT=ORDER_CREATED ORDER_ID={} USER_ID={} TOTAL={} CORRELATION_ID={}",
            savedOrder.getId(), savedOrder.getUserId(), savedOrder.getTotal(), savedOrder.getCorrelationId());
        return savedOrder;
    }

    @Transactional(readOnly = true)
    public Optional<Order> findOrderFor(String customerId, String idempotencyKey) {
        return repository.findFirstByUserIdAndIdempotencyKey(customerId, idempotencyKey);
    }
}
